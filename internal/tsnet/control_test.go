package tsnet

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"net/netip"
	"strings"
	"testing"
	"time"

	"github.com/tale/headplane/internal/agentctl"
	"tailscale.com/ipn/ipnext"
	"tailscale.com/ipn/ipnstate"
	"tailscale.com/types/key"
)

func TestManagePathOK(t *testing.T) {
	for _, c := range []struct {
		method, path string
		want         bool
	}{
		{"GET", "/v1/status", true},
		{"POST", "/v1/status", false},
		{"GET", "/v1/settings", true},
		{"POST", "/v1/settings", true},
		{"DELETE", "/v1/settings", false},
		{"POST", "/v1/files/delete", false},
		{"GET", "/v1/status/../pair", false},
	} {
		if got := managePathOK(c.method, c.path); got != c.want {
			t.Errorf("managePathOK(%s %s) = %v", c.method, c.path, got)
		}
	}
}

func TestPacedReader(t *testing.T) {
	start := time.Now()
	in := strings.Repeat("x", 100_000)
	out, err := io.ReadAll(&pacedReader{ctx: context.Background(), r: strings.NewReader(in), bytesPerSecond: 500_000})
	if err != nil || string(out) != in {
		t.Fatalf("%d bytes, %v", len(out), err)
	}
	if took := time.Since(start); took < 150*time.Millisecond {
		t.Fatalf("100 kB at 500 kB/s took %v", took)
	}

	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	p := &pacedReader{ctx: ctx, r: strings.NewReader(in), bytesPerSecond: 1}
	if _, err := io.ReadAll(p); !errors.Is(err, context.Canceled) {
		t.Fatalf("a cancelled read gave %v", err)
	}
}

func TestTaildropIsLinkedIn(t *testing.T) {
	for def := range ipnext.Extensions() {
		if def.Name() == "taildrop" {
			return
		}
	}
	t.Fatal("without the taildrop extension the agent cannot send files")
}

func TestPingResultAndRanking(t *testing.T) {
	relay := pingResult(&ipnstate.PingResult{LatencySeconds: 0.01, DERPRegionCode: "headscale"}, nil)
	direct := pingResult(&ipnstate.PingResult{LatencySeconds: 0.05, Endpoint: "1.2.3.4:41641"}, nil)
	none := pingResult(nil, errors.New("timeout"))
	if relay.Path != agentctl.PathRelay || relay.Via != "headscale" || direct.Path != agentctl.PathDirect {
		t.Fatalf("relay=%+v direct=%+v", relay, direct)
	}
	if !betterPing(direct, relay) || betterPing(relay, direct) || !betterPing(relay, none) || betterPing(none, relay) {
		t.Fatal("direct must beat relay, and any answer must beat none")
	}
}

func TestFindPeer(t *testing.T) {
	self, peer, other := key.NewNode().Public(), key.NewNode().Public(), key.NewNode().Public()
	st := &ipnstate.Status{
		Self: &ipnstate.PeerStatus{PublicKey: self},
		Peer: map[key.NodePublic]*ipnstate.PeerStatus{peer: {
			ID: "7", TailscaleIPs: []netip.Addr{netip.MustParseAddr("fd7a::1"), netip.MustParseAddr("100.64.0.7")},
		}},
	}
	if p, addr, err := findPeer(st, peer); err != nil || p.ID != "7" || addr.String() != "100.64.0.7" {
		t.Fatalf("peer = %v %v %v", p, addr, err)
	}
	if _, _, err := findPeer(st, self); !errors.Is(err, errSelf) {
		t.Fatalf("self: %v", err)
	}
	if _, _, err := findPeer(st, other); !errors.Is(err, errNoPeer) {
		t.Fatalf("unknown: %v", err)
	}
}

func TestFileNameOK(t *testing.T) {
	for name, want := range map[string]bool{
		"photo 1.jpg": true, "": false, "..": false, "a/b": false, `a\b`: false, strings.Repeat("x", 256): false,
	} {
		if got := FileNameOK(name); got != want {
			t.Errorf("FileNameOK(%q) = %v", name, got)
		}
	}
}

func TestDoManage(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch {
		case r.Header.Get("X-Tailsocks-Remote") != "2":
			t.Error("missing client header")
		case r.URL.Path == "/v1/hello":
			_, _ = w.Write([]byte("<html>"))
			return
		case r.Header.Get("Authorization") != "Bearer tok" || r.Header.Get("Content-Type") != "application/json":
			t.Errorf("headers = %v", r.Header)
		}
		w.WriteHeader(http.StatusConflict)
		_, _ = w.Write([]byte(`{"error":"refused"}`))
	}))
	defer srv.Close()
	dial := (&net.Dialer{}).DialContext
	addr := strings.TrimPrefix(srv.URL, "http://")

	got := doManage(context.Background(), dial, addr, agentctl.ManageRequest{
		Method: "POST", Path: "/v1/exit-node", Token: "tok", Body: json.RawMessage(`{"id":"1"}`),
	})
	if got.Status != http.StatusConflict || string(got.Body) != `{"error":"refused"}` {
		t.Fatalf("got %+v", got)
	}
	if got := doManage(context.Background(), dial, addr, agentctl.ManageRequest{Method: "GET", Path: "/v1/hello"}); got.Status != 0 || got.Error == "" {
		t.Fatalf("non-JSON answer: %+v", got)
	}
	srv.Close()
	if got := doManage(context.Background(), dial, addr, agentctl.ManageRequest{Method: "GET", Path: "/v1/status"}); got.Status != 0 || got.Error == "" {
		t.Fatalf("closed port: %+v", got)
	}
}
