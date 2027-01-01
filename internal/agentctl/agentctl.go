// Package agentctl is the contract of the agent's control socket: a small
// HTTP API the Headplane agent serves on a Unix socket in its work
// directory, used by the Headplane server for things the line-based sync
// protocol cannot carry (pings, file streams, TailSocks management).
//
// It holds only the shared types and the client, so the server does not
// link any Tailscale code.
package agentctl

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"path/filepath"
	"time"
)

// SocketName is the socket's file name inside the agent's work directory.
const SocketName = "agent.sock"

// SocketPath is where the agent with this work directory listens.
func SocketPath(workDir string) string { return filepath.Join(workDir, SocketName) }

// PingRequest names the peer to ping by its node key ("nodekey:...").
type PingRequest struct {
	NodeKey string `json:"nodeKey"`
}

// Ways a ping reached its peer.
const (
	PathDirect    = "direct"
	PathPeerRelay = "peer-relay"
	PathRelay     = "relay"
)

// PingResponse is the best answer out of a few pings.
type PingResponse struct {
	OK        bool    `json:"ok"`
	LatencyMs float64 `json:"latencyMs,omitempty"`
	// Path is one of the Path constants; Via is the endpoint or relay code.
	Path  string `json:"path,omitempty"`
	Via   string `json:"via,omitempty"`
	Error string `json:"error,omitempty"`
}

// FileTargets lists the node keys that accept files from the agent.
type FileTargets struct {
	NodeKeys []string `json:"nodeKeys"`
}

// ManageRequest is one request for a peer's TailSocks management port.
type ManageRequest struct {
	NodeKey string          `json:"nodeKey"`
	Method  string          `json:"method"`
	Path    string          `json:"path"`
	Token   string          `json:"token,omitempty"`
	Body    json.RawMessage `json:"body,omitempty"`
}

// ManageResponse is what the peer answered. Status is 0 when nothing did.
type ManageResponse struct {
	Status int             `json:"status"`
	Body   json.RawMessage `json:"body,omitempty"`
	// PeerID is the peer's stable node ID, to check its own claim against.
	PeerID string `json:"peerId,omitempty"`
	Error  string `json:"error,omitempty"`
}

// Error is a refusal from the agent itself.
type Error struct {
	Status  int    `json:"-"`
	Message string `json:"error"`
}

func (e *Error) Error() string { return e.Message }

// ErrUnavailable means the agent's socket did not answer: the agent is
// still starting, has died, or predates the control socket.
var ErrUnavailable = errors.New("the Headplane agent is not ready")

// Client talks to the agent's control socket.
type Client struct{ http *http.Client }

// NewClient returns a client for the agent using workDir.
func NewClient(workDir string) *Client {
	sock := SocketPath(workDir)
	return &Client{http: &http.Client{Transport: &http.Transport{
		DialContext: func(ctx context.Context, _, _ string) (net.Conn, error) {
			c, err := (&net.Dialer{Timeout: 2 * time.Second}).DialContext(ctx, "unix", sock)
			if err != nil {
				return nil, fmt.Errorf("%w: %w", ErrUnavailable, err)
			}
			return c, nil
		},
		// Calls are rare; do not keep buffers around between them.
		DisableKeepAlives: true,
	}}}
}

func (c *Client) do(ctx context.Context, method, path string, body io.Reader, size int64, out any) error {
	req, err := http.NewRequestWithContext(ctx, method, "http://agent"+path, body)
	if err != nil {
		return err
	}
	if body != nil {
		req.ContentLength = size
		if size == 0 {
			req.Body = http.NoBody
		}
	}
	resp, err := c.http.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	if resp.StatusCode >= 300 {
		e := &Error{Status: resp.StatusCode}
		if json.NewDecoder(io.LimitReader(resp.Body, 64<<10)).Decode(e) != nil || e.Message == "" {
			e.Message = "the agent could not do that"
		}
		return e
	}
	if out == nil {
		return nil
	}
	return json.NewDecoder(io.LimitReader(resp.Body, 4<<20)).Decode(out)
}

func (c *Client) post(ctx context.Context, path string, in, out any) error {
	raw, err := json.Marshal(in)
	if err != nil {
		return err
	}
	return c.do(ctx, http.MethodPost, path, bytes.NewReader(raw), int64(len(raw)), out)
}

// Ping pings a peer.
func (c *Client) Ping(ctx context.Context, nodeKey string) (out PingResponse, err error) {
	err = c.post(ctx, "/ping", PingRequest{NodeKey: nodeKey}, &out)
	return out, err
}

// FileTargets lists the peers that accept files.
func (c *Client) FileTargets(ctx context.Context) (out FileTargets, err error) {
	err = c.do(ctx, http.MethodGet, "/file-targets", nil, 0, &out)
	return out, err
}

// SendFile streams size bytes of r to a peer with Taildrop.
func (c *Client) SendFile(ctx context.Context, nodeKey, name string, size int64, r io.Reader) error {
	q := url.Values{"node": {nodeKey}, "name": {name}}
	return c.do(ctx, http.MethodPut, "/file?"+q.Encode(), r, size, nil)
}

// Manage passes one request on to a peer's TailSocks.
func (c *Client) Manage(ctx context.Context, in ManageRequest) (out ManageResponse, err error) {
	err = c.post(ctx, "/manage", in, &out)
	return out, err
}
