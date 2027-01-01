package tsnet

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/netip"
	"os"
	"runtime/debug"
	"strings"
	"time"

	"github.com/tale/headplane/internal/agentctl"
	"github.com/tale/headplane/internal/util"
	// tsnet leaves Taildrop out unless it is asked for.
	_ "tailscale.com/feature/taildrop"
	"tailscale.com/ipn/ipnstate"
	"tailscale.com/tailcfg"
	"tailscale.com/types/key"
)

const (
	// tailsocksPort is TailSocks' fixed remote-management port.
	tailsocksPort = 28115

	pingAttempts       = 4
	pingAttemptTimeout = 2500 * time.Millisecond
	manageTimeout      = 12 * time.Second
	manageDialTimeout  = 6 * time.Second
	sendRate           = 8 << 20
	// Long enough after a file for its connection to be gone.
	freeMemoryAfter = 10 * time.Second
	maxControlBody  = 64 << 10
	maxManageAnswer = 1 << 20
)

// managePaths is everything Headplane may ask of a TailSocks.
var managePaths = map[string]string{
	"/v1/hello":      http.MethodGet,
	"/v1/pair":       http.MethodPost,
	"/v1/unpair":     http.MethodPost,
	"/v1/status":     http.MethodGet,
	"/v1/exit-nodes": http.MethodGet,
	"/v1/exit-node":  http.MethodPost,
	"/v1/settings":   "",
	"/v1/actions":    http.MethodPost,
	"/v1/confirm":    http.MethodPost,
	"/v1/diag/log":   http.MethodGet,
}

func managePathOK(method, path string) bool {
	want, ok := managePaths[path]
	return ok && (want == method || (want == "" && (method == http.MethodGet || method == http.MethodPost)))
}

// control serves the agent's control socket (see package agentctl).
type control struct {
	agent *TSAgent
	// pings bounds concurrent pings, sending allows one file at a time: the
	// agent often shares a very small machine with Headscale.
	pings   chan struct{}
	sending chan struct{}
}

// ServeControl listens on the control socket in workDir until the process
// ends. Failing to listen only costs the features that need it.
func (s *TSAgent) ServeControl(workDir string) error {
	path := agentctl.SocketPath(workDir)
	if err := os.Remove(path); err != nil && !errors.Is(err, os.ErrNotExist) {
		return err
	}
	l, err := net.Listen("unix", path)
	if err != nil {
		return err
	}
	if err := os.Chmod(path, 0o600); err != nil {
		l.Close()
		return err
	}
	c := &control{agent: s, pings: make(chan struct{}, 3), sending: make(chan struct{}, 1)}
	srv := &http.Server{Handler: c.handler(), ReadHeaderTimeout: 5 * time.Second}
	go func() {
		if err := srv.Serve(l); err != nil {
			util.GetLogger().Error("Control socket closed: %s", err)
		}
	}()
	return nil
}

func (c *control) handler() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("POST /ping", c.ping)
	mux.HandleFunc("GET /file-targets", c.fileTargets)
	mux.HandleFunc("PUT /file", c.sendFile)
	mux.HandleFunc("POST /manage", c.manage)
	return mux
}

func reply(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(v)
}

func refuse(w http.ResponseWriter, status int, format string, args ...any) {
	reply(w, status, agentctl.Error{Message: fmt.Sprintf(format, args...)})
}

func decode(w http.ResponseWriter, r *http.Request, into any) bool {
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, maxControlBody)).Decode(into); err != nil {
		refuse(w, http.StatusBadRequest, "bad request")
		return false
	}
	return true
}

var (
	errNoPeer = errors.New("this device is not visible to the Headplane agent")
	errSelf   = errors.New("this is the Headplane agent itself")
)

// peer resolves a node key in the agent's own network map, so callers can
// only ever reach peers and never an arbitrary address.
func (c *control) peer(ctx context.Context, nodeKey string) (*ipnstate.PeerStatus, netip.Addr, error) {
	var k key.NodePublic
	if err := k.UnmarshalText([]byte(nodeKey)); err != nil {
		return nil, netip.Addr{}, errNoPeer
	}
	st, err := c.agent.Lc.Status(ctx)
	if err != nil {
		return nil, netip.Addr{}, fmt.Errorf("the agent could not read its network: %w", err)
	}
	return findPeer(st, k)
}

func findPeer(st *ipnstate.Status, k key.NodePublic) (*ipnstate.PeerStatus, netip.Addr, error) {
	if st.Self != nil && st.Self.PublicKey == k {
		return nil, netip.Addr{}, errSelf
	}
	p := st.Peer[k]
	if p == nil || len(p.TailscaleIPs) == 0 {
		return nil, netip.Addr{}, errNoPeer
	}
	addr := p.TailscaleIPs[0]
	for _, ip := range p.TailscaleIPs {
		if ip.Is4() {
			addr = ip
			break
		}
	}
	return p, addr, nil
}

func (c *control) ping(w http.ResponseWriter, r *http.Request) {
	var in agentctl.PingRequest
	if !decode(w, r, &in) {
		return
	}
	select {
	case c.pings <- struct{}{}:
		defer func() { <-c.pings }()
	case <-r.Context().Done():
		return
	}
	_, addr, err := c.peer(r.Context(), in.NodeKey)
	if err != nil {
		reply(w, http.StatusOK, agentctl.PingResponse{Error: err.Error()})
		return
	}

	best := agentctl.PingResponse{Error: "No answer"}
	for i := range pingAttempts {
		ctx, cancel := context.WithTimeout(r.Context(), pingAttemptTimeout)
		res, err := c.agent.Lc.Ping(ctx, addr, tailcfg.PingDisco)
		cancel()
		if r.Context().Err() != nil {
			return
		}
		got := pingResult(res, err)
		if betterPing(got, best) {
			best = got
		}
		// A direct path is the best there is. Two silent tries mean the
		// peer is gone; a relayed answer is worth another try, since the
		// first pings are what sets a direct path up.
		if best.Path == agentctl.PathDirect || (!best.OK && i >= 1) {
			break
		}
		if i < pingAttempts-1 {
			time.Sleep(400 * time.Millisecond)
		}
	}
	reply(w, http.StatusOK, best)
}

func pingResult(res *ipnstate.PingResult, err error) agentctl.PingResponse {
	if err != nil || res == nil {
		return agentctl.PingResponse{Error: "No answer"}
	}
	if res.Err != "" {
		return agentctl.PingResponse{Error: res.Err}
	}
	out := agentctl.PingResponse{OK: true, LatencyMs: res.LatencySeconds * 1000}
	switch {
	case res.PeerRelay != "":
		out.Path, out.Via = agentctl.PathPeerRelay, res.PeerRelay
	case res.Endpoint != "":
		out.Path, out.Via = agentctl.PathDirect, res.Endpoint
	default:
		out.Path, out.Via = agentctl.PathRelay, res.DERPRegionCode
	}
	return out
}

func betterPing(a, b agentctl.PingResponse) bool {
	if a.OK != b.OK {
		return a.OK
	}
	if !a.OK {
		return true // the latest reason
	}
	rank := map[string]int{agentctl.PathRelay: 0, agentctl.PathPeerRelay: 1, agentctl.PathDirect: 2}
	if rank[a.Path] != rank[b.Path] {
		return rank[a.Path] > rank[b.Path]
	}
	return a.LatencyMs < b.LatencyMs
}

func (c *control) fileTargets(w http.ResponseWriter, r *http.Request) {
	targets, err := c.agent.Lc.FileTargets(r.Context())
	if err != nil {
		refuse(w, http.StatusConflict, "Taildrop is not available: %v", err)
		return
	}
	out := agentctl.FileTargets{NodeKeys: []string{}}
	for _, t := range targets {
		if t.Node != nil {
			out.NodeKeys = append(out.NodeKeys, t.Node.Key.String())
		}
	}
	reply(w, http.StatusOK, out)
}

func (c *control) sendFile(w http.ResponseWriter, r *http.Request) {
	name := r.URL.Query().Get("name")
	if !FileNameOK(name) {
		refuse(w, http.StatusBadRequest, "That file name cannot be sent")
		return
	}
	if r.ContentLength < 0 {
		refuse(w, http.StatusLengthRequired, "The file's size is not known")
		return
	}
	select {
	case c.sending <- struct{}{}:
		defer func() {
			<-c.sending
			// Go would hold on to the tens of megabytes a transfer takes.
			time.AfterFunc(freeMemoryAfter, debug.FreeOSMemory)
		}()
	default:
		refuse(w, http.StatusTooManyRequests, "Another file is being sent. Try again when it is done")
		return
	}
	peer, _, err := c.peer(r.Context(), r.URL.Query().Get("node"))
	if err != nil {
		refuse(w, http.StatusNotFound, "%v", err)
		return
	}
	// PushFile streams: nothing is written to this machine's disk.
	body := &pacedReader{ctx: r.Context(), r: r.Body, bytesPerSecond: sendRate}
	if err := c.agent.Lc.PushFile(r.Context(), peer.ID, r.ContentLength, name, body); err != nil {
		refuse(w, http.StatusBadGateway, "The device did not take the file: %v", err)
		return
	}
	reply(w, http.StatusOK, struct{}{})
}

// pacedReader reads at a bounded rate, which keeps the buffers on the way to
// the device short and leaves the processor some time for Headscale.
type pacedReader struct {
	ctx            context.Context
	r              io.Reader
	bytesPerSecond int
	next           time.Time
}

func (p *pacedReader) Read(b []byte) (int, error) {
	if wait := time.Until(p.next); wait > 0 {
		select {
		case <-time.After(wait):
		case <-p.ctx.Done():
			return 0, p.ctx.Err()
		}
	}
	if len(b) > 256<<10 {
		b = b[:256<<10]
	}
	n, err := p.r.Read(b)
	// Time lost to a slow device is not made up for with a burst.
	if now := time.Now(); p.next.Before(now) {
		p.next = now
	}
	p.next = p.next.Add(time.Duration(n) * time.Second / time.Duration(p.bytesPerSecond))
	return n, err
}

// FileNameOK reports whether name is a plain file name.
func FileNameOK(name string) bool {
	return name != "" && name != "." && name != ".." && len(name) <= 255 &&
		!strings.ContainsAny(name, "/\\\x00")
}

func (c *control) manage(w http.ResponseWriter, r *http.Request) {
	var in agentctl.ManageRequest
	if !decode(w, r, &in) {
		return
	}
	if !managePathOK(in.Method, in.Path) {
		refuse(w, http.StatusBadRequest, "not a management request")
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), manageTimeout)
	defer cancel()
	peer, addr, err := c.peer(ctx, in.NodeKey)
	if err != nil {
		reply(w, http.StatusOK, agentctl.ManageResponse{Error: err.Error()})
		return
	}
	out := doManage(ctx, c.agent.Dial, netip.AddrPortFrom(addr, tailsocksPort).String(), in)
	out.PeerID = string(peer.ID)
	reply(w, http.StatusOK, out)
}

type dialFunc func(ctx context.Context, network, addr string) (net.Conn, error)

func doManage(ctx context.Context, dial dialFunc, addr string, in agentctl.ManageRequest) agentctl.ManageResponse {
	fail := func(msg string) agentctl.ManageResponse { return agentctl.ManageResponse{Error: msg} }
	var body io.Reader
	if in.Method == http.MethodPost {
		if len(in.Body) == 0 {
			in.Body = json.RawMessage("{}")
		}
		body = strings.NewReader(string(in.Body))
	}
	req, err := http.NewRequestWithContext(ctx, in.Method, "http://"+addr+in.Path, body)
	if err != nil {
		return fail("bad request")
	}
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	if in.Token != "" {
		req.Header.Set("Authorization", "Bearer "+in.Token)
	}
	// Says that this client knows the current API, not just its first build.
	req.Header.Set("X-Tailsocks-Remote", "2")
	// Machines that drop the attempt silently should not take the whole time.
	dialSoon := func(ctx context.Context, network, addr string) (net.Conn, error) {
		ctx, cancel := context.WithTimeout(ctx, manageDialTimeout)
		defer cancel()
		return dial(ctx, network, addr)
	}
	client := &http.Client{
		Transport: &http.Transport{DialContext: dialSoon, DisableKeepAlives: true},
		// The API never redirects, and a redirect would take the token along.
		CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
	}
	resp, err := client.Do(req)
	if err != nil {
		return fail("The device did not answer")
	}
	defer resp.Body.Close()
	raw, err := io.ReadAll(io.LimitReader(resp.Body, maxManageAnswer))
	if err != nil {
		return fail("The device stopped answering")
	}
	if !json.Valid(raw) {
		return fail("Something other than TailSocks answered")
	}
	return agentctl.ManageResponse{Status: resp.StatusCode, Body: raw}
}
