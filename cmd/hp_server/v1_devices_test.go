package main

import (
	"encoding/json"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"testing"

	"github.com/tale/headplane/internal/agent"
	"github.com/tale/headplane/internal/agentctl"
	"github.com/tale/headplane/internal/auth"
)

// fakeAgent serves the control socket with h and returns a manager whose
// client talks to it.
func fakeAgent(t *testing.T, srv *Server, h http.HandlerFunc) {
	t.Helper()
	// t.TempDir is too long for a socket path on some systems.
	dir, err := os.MkdirTemp("", "hp")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { os.RemoveAll(dir) })
	l, err := net.Listen("unix", agentctl.SocketPath(dir))
	if err != nil {
		t.Skipf("no unix sockets here: %v", err)
	}
	hs := &http.Server{Handler: h}
	go func() { _ = hs.Serve(l) }()
	t.Cleanup(func() { hs.Close() })
	srv.agentMgr = agent.NewManagerForTest(agentctl.NewClient(dir), srv.authSvc)
}

func deviceStub() *stubHeadscaleV1 {
	stub := defaultStub()
	stub.nodes[0]["nodeKey"] = "nodekey:one"
	return stub
}

func TestDevicesWithoutAgent(t *testing.T) {
	srv, _, cookie := testV1Server(t, deviceStub())
	if rec := v1Post(t, srv, cookie, "/devices/1/ping", nil); rec.Code != http.StatusConflict {
		t.Fatalf("status = %d (%s)", rec.Code, rec.Body)
	}
	if rec := v1Post(t, srv, "", "/devices/1/ping", nil); rec.Code != http.StatusUnauthorized {
		t.Fatalf("no session: %d", rec.Code)
	}
	if rec := v1Get(t, srv, cookie, "/devices/1/ping"); rec.Code != http.StatusMethodNotAllowed {
		t.Fatalf("wrong method: %d", rec.Code)
	}
	if rec := v1Get(t, srv, cookie, "/devices/1/nope"); rec.Code != http.StatusNotFound {
		t.Fatalf("unknown op: %d", rec.Code)
	}
}

func TestDevicePingAndPermissions(t *testing.T) {
	srv, _, cookie := testV1Server(t, deviceStub())
	fakeAgent(t, srv, func(w http.ResponseWriter, r *http.Request) {
		var in agentctl.PingRequest
		_ = json.NewDecoder(r.Body).Decode(&in)
		if r.URL.Path != "/ping" || in.NodeKey != "nodekey:one" {
			t.Errorf("agent asked %s %+v", r.URL.Path, in)
		}
		_, _ = w.Write([]byte(`{"ok":true,"latencyMs":12.5,"path":"direct","via":"1.2.3.4:5"}`))
	})
	rec := v1Post(t, srv, cookie, "/devices/1/ping", nil)
	if body := decodeBody(t, rec); rec.Code != http.StatusOK || body["path"] != "direct" {
		t.Fatalf("%d %v", rec.Code, body)
	}
	if rec := v1Post(t, srv, cookie, "/devices/99/ping", nil); rec.Code != http.StatusNotFound {
		t.Fatalf("unknown machine: %d", rec.Code)
	}
	member := memberCookie(t, srv)
	srv.authSvc = auth.NewService(srv.authSvc.DB(), "0123456789abcdef0123456789abcdef", "valid-key", auth.CookieOptions{
		Name: "_hp_auth", Path: "/admin", MaxAge: 3600,
	})
	for _, op := range []string{"ping", "manage/unpair"} {
		if rec := v1Post(t, srv, member, "/devices/1/"+op, nil); rec.Code != http.StatusForbidden {
			t.Fatalf("member, %s: %d (%s)", op, rec.Code, rec.Body)
		}
	}
}

func putFile(srv *Server, cookie, name string, body io.Reader, size int64) *httptest.ResponseRecorder {
	req := httptest.NewRequest(http.MethodPut, "/admin/api/v1/devices/1/file?name="+name, body)
	req.ContentLength = size
	req.Header.Set("Cookie", cookie)
	rec := httptest.NewRecorder()
	srv.ServeHTTP(rec, req)
	return rec
}

func TestDeviceSendFile(t *testing.T) {
	srv, _, cookie := testV1Server(t, deviceStub())
	fakeAgent(t, srv, func(w http.ResponseWriter, r *http.Request) {
		raw, _ := io.ReadAll(r.Body)
		q := r.URL.Query()
		if q.Get("name") != "a b.txt" || q.Get("node") != "nodekey:one" || string(raw) != "hello" || r.ContentLength != 5 {
			w.WriteHeader(http.StatusBadGateway)
			_, _ = w.Write([]byte(`{"error":"The device did not take the file"}`))
			return
		}
		_, _ = w.Write([]byte(`{}`))
	})
	if rec := putFile(srv, cookie, "a%20b.txt", strings.NewReader("hello"), 5); rec.Code != http.StatusOK {
		t.Fatalf("%d %s", rec.Code, rec.Body)
	}
	rec := putFile(srv, cookie, "other", strings.NewReader("hello"), 5)
	if rec.Code != http.StatusBadGateway || !strings.Contains(rec.Body.String(), "did not take") {
		t.Fatalf("%d %s", rec.Code, rec.Body)
	}
	if rec := putFile(srv, cookie, "big", strings.NewReader(""), maxSendFile+1); rec.Code != http.StatusRequestEntityTooLarge {
		t.Fatalf("too big: %d", rec.Code)
	}
	if rec := putFile(srv, cookie, "x", strings.NewReader(""), -1); rec.Code != http.StatusLengthRequired {
		t.Fatalf("no length: %d", rec.Code)
	}
}

func TestDeviceManageLifecycle(t *testing.T) {
	srv, _, cookie := testV1Server(t, deviceStub())
	revoked := false
	var lastBody string
	fakeAgent(t, srv, func(w http.ResponseWriter, r *http.Request) {
		var in agentctl.ManageRequest
		_ = json.NewDecoder(r.Body).Decode(&in)
		lastBody = string(in.Body)
		answer := func(status int, body string) {
			_ = json.NewEncoder(w).Encode(agentctl.ManageResponse{Status: status, Body: json.RawMessage(body), PeerID: "7"})
		}
		switch {
		case in.Path == "/v1/hello":
			answer(200, `{"app":"tailsocks","api":1,"nodeId":"7","pairing":true}`)
		case in.Path == "/v1/pair" && lastBody == `{"code":"123456"}`:
			answer(200, `{"token":"tok","class":"owner","nodeId":"7"}`)
		case in.Path == "/v1/pair":
			answer(403, `{"error":"wrong","attemptsLeft":4}`)
		case revoked || in.Token != "tok":
			answer(401, `{"error":"unauthorized"}`)
		case in.Path == "/v1/settings" && in.Method == "GET":
			answer(503, `{"error":"unavailable"}`)
		case in.Path == "/v1/exit-node":
			answer(200, `{"guard":{"id":"g1","seconds":60,"after":5}}`)
		default:
			answer(200, `{"running":true}`)
		}
	})

	if b := decodeBody(t, v1Get(t, srv, cookie, "/devices/1/manage")); b["paired"] != false || b["offered"] != true || b["showingCode"] != true {
		t.Fatalf("before pairing: %v", b)
	}
	if rec := v1Post(t, srv, cookie, "/devices/1/manage/pair", map[string]any{"code": "12ab56"}); rec.Code != http.StatusBadRequest {
		t.Fatalf("bad code: %d", rec.Code)
	}
	rec := v1Post(t, srv, cookie, "/devices/1/manage/pair", map[string]any{"code": "000000"})
	if b := decodeBody(t, rec); rec.Code != http.StatusConflict || b["attemptsLeft"] != float64(4) {
		t.Fatalf("wrong code: %d %v", rec.Code, b)
	}
	rec = v1Post(t, srv, cookie, "/devices/1/manage/pair", map[string]any{"code": "123 456"})
	if rec.Code != http.StatusOK || strings.Contains(rec.Body.String(), "tok") {
		t.Fatalf("pair: %d %s", rec.Code, rec.Body)
	}
	// One part failing leaves the rest usable.
	if b := decodeBody(t, v1Get(t, srv, cookie, "/devices/1/manage")); b["paired"] != true || b["status"] == nil || b["settings"] != nil {
		t.Fatalf("paired: %v", b)
	}
	rec = v1Post(t, srv, cookie, "/devices/1/manage/exit-node", map[string]any{"id": "2", "guard": "true", "extra": "x"})
	if rec.Code != http.StatusOK || lastBody != `{"guard":true,"id":"2"}` {
		t.Fatalf("exit node: %d, sent %s", rec.Code, lastBody)
	}
	revoked = true
	rec = v1Get(t, srv, cookie, "/devices/1/manage")
	if b := decodeBody(t, rec); rec.Code != http.StatusConflict || b["code"] != "not_paired" {
		t.Fatalf("revoked: %d %v", rec.Code, b)
	}
	if b := decodeBody(t, v1Get(t, srv, cookie, "/devices/1/manage")); b["paired"] != false {
		t.Fatalf("token was kept after the device refused it: %v", b)
	}
}

func TestManagedTokenIsSealed(t *testing.T) {
	srv, _, _ := testV1Server(t, deviceStub())
	if err := srv.authSvc.SaveManagedDevice("nodekey:one", "secret-token", "owner", "me"); err != nil {
		t.Fatal(err)
	}
	got, err := srv.authSvc.ManagedDeviceToken("nodekey:one")
	if err != nil || got != "secret-token" {
		t.Fatalf("%q %v", got, err)
	}
	if _, err := srv.authSvc.ManagedDeviceToken("nodekey:two"); err == nil {
		t.Fatal("an unknown device had a token")
	}
}

func TestDismissWarning(t *testing.T) {
	srv, _, cookie := testV1Server(t, deviceStub())
	dismissed := func() int {
		return len(decodeBody(t, v1Get(t, srv, cookie, "/machines"))["dismissedWarnings"].([]any))
	}
	v1Post(t, srv, cookie, "/warnings/dismiss", map[string]any{"key": "overlap:1"})
	v1Post(t, srv, cookie, "/warnings/dismiss", map[string]any{"key": "overlap:1"})
	if n := dismissed(); n != 1 {
		t.Fatalf("dismissed = %d", n)
	}
	v1Post(t, srv, cookie, "/warnings/dismiss", map[string]any{"key": "overlap:1", "dismissed": "false"})
	if n := dismissed(); n != 0 {
		t.Fatalf("after undo = %d", n)
	}
	if rec := v1Post(t, srv, memberCookie(t, srv), "/warnings/dismiss", map[string]any{"key": "x"}); rec.Code != http.StatusForbidden {
		t.Fatalf("member: %d", rec.Code)
	}
}
