package main

import (
	"encoding/json"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/tale/headplane/internal/auth"
	"github.com/tale/headplane/internal/passkey"
	"github.com/tale/headplane/internal/serverconfig"
)

func linkServer(t *testing.T) *Server {
	t.Helper()
	srv := testAuthServer(t, "http://headscale.invalid")
	srv.passkeySvc = passkey.NewService(srv.authSvc.DB(), "", slog.New(slog.NewTextHandler(io.Discard, nil)))
	t.Cleanup(srv.passkeySvc.Stop)
	return srv
}

// linkPost sends a JSON POST like the SPA does; mutate can alter the request.
func linkPost(t *testing.T, srv *Server, action, cookie string, body map[string]any, mutate func(*http.Request)) (*httptest.ResponseRecorder, map[string]any) {
	t.Helper()
	raw, _ := json.Marshal(body)
	req := httptest.NewRequest(http.MethodPost, "/admin/api/v1/link-login/"+action, strings.NewReader(string(raw)))
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("User-Agent", "Galaxy")
	if cookie != "" {
		req.Header.Set("Cookie", cookie)
	}
	if mutate != nil {
		mutate(req)
	}
	rec := httptest.NewRecorder()
	srv.ServeHTTP(rec, req)
	out := map[string]any{}
	_ = json.Unmarshal(rec.Body.Bytes(), &out)
	return rec, out
}

func cookiePair(setCookie string) string {
	pair, _, _ := strings.Cut(setCookie, ";")
	return pair
}

func principalFor(t *testing.T, srv *Server, cookie string) *auth.Principal {
	t.Helper()
	req := httptest.NewRequest(http.MethodGet, "/admin/", nil)
	req.Header.Set("Cookie", cookie)
	p, err := srv.authSvc.Require(req)
	if err != nil {
		t.Fatalf("session is not valid: %v", err)
	}
	return p
}

func TestLinkLoginSignsInAsApprover(t *testing.T) {
	for _, kind := range []string{"passkey", "oidc", "api_key"} {
		t.Run(kind, func(t *testing.T) {
			srv := linkServer(t)
			userID, err := srv.authSvc.FindOrCreateUser("sub", nil, nil, nil)
			if err != nil {
				t.Fatal(err)
			}
			const life = 10 * time.Minute
			var setCookie string
			switch kind {
			case "passkey":
				setCookie, err = srv.authSvc.CreatePasskeySession(userID, auth.CookieProfile{Name: "Owner"}, life)
			case "oidc":
				tok := "id-token"
				setCookie, err = srv.authSvc.CreateOidcSession(userID, auth.CookieProfile{Name: "Owner"}, &tok, life)
			case "api_key":
				setCookie, err = srv.authSvc.CreateAPIKeySession("hs-key", "hs...", life)
			}
			if err != nil {
				t.Fatal(err)
			}
			approverCookie := cookiePair(setCookie)
			approver := principalFor(t, srv, approverCookie)

			_, started := linkPost(t, srv, "start", "", nil, nil)
			_, details := linkPost(t, srv, "details", approverCookie, map[string]any{"code": started["code"]}, nil)
			if details["number"] != started["number"] || details["userAgent"] != "Galaxy" {
				t.Fatalf("details = %v, started = %v", details, started)
			}
			rec, polled := linkPost(t, srv, "poll", "", map[string]any{"secret": started["secret"]}, nil)
			if polled["status"] != "pending" || rec.Header().Get("Set-Cookie") != "" {
				t.Fatalf("unapproved poll: %v, cookie %q", polled, rec.Header().Get("Set-Cookie"))
			}
			if rec, _ := linkPost(t, srv, "decide", approverCookie, map[string]any{"code": started["code"], "approve": true}, nil); rec.Code != http.StatusOK {
				t.Fatalf("approve: %d %s", rec.Code, rec.Body)
			}
			rec, polled = linkPost(t, srv, "poll", "", map[string]any{"secret": started["secret"]}, nil)
			if polled["status"] != "approved" {
				t.Fatalf("approved poll: %v", polled)
			}
			linked := principalFor(t, srv, cookiePair(rec.Header().Get("Set-Cookie")))
			if linked.Kind != kind || linked.UserID != approver.UserID || linked.APIKey != approver.APIKey {
				t.Fatalf("linked principal %+v does not match approver %+v", linked, approver)
			}
			if linked.SessionID == approver.SessionID {
				t.Fatal("linked device must get its own session")
			}
			if linked.ExpiresAt > approver.ExpiresAt {
				t.Fatalf("linked session outlives the approver: %d > %d", linked.ExpiresAt, approver.ExpiresAt)
			}
			if linked.IDToken != nil {
				t.Fatal("linked session must not carry the approver's ID token")
			}
			if _, polled = linkPost(t, srv, "poll", "", map[string]any{"secret": started["secret"]}, nil); polled["status"] != "expired" {
				t.Fatalf("second claim: %v, want expired", polled)
			}
		})
	}
}

func TestLinkLoginRefusals(t *testing.T) {
	srv := linkServer(t)
	setCookie, err := srv.authSvc.CreateAPIKeySession("hs-key", "hs...", time.Hour)
	if err != nil {
		t.Fatal(err)
	}
	cookie := cookiePair(setCookie)
	_, started := linkPost(t, srv, "start", "", nil, nil)
	approve := map[string]any{"code": started["code"], "approve": true}

	cases := []struct {
		name, action, cookie string
		body                 map[string]any
		mutate               func(*http.Request)
		want                 int
	}{
		{"decide signed out", "decide", "", approve, nil, http.StatusUnauthorized},
		{"details signed out", "details", "", approve, nil, http.StatusUnauthorized},
		{"unknown code", "decide", cookie, map[string]any{"code": "nope", "approve": true}, nil, http.StatusNotFound},
		{"no decision", "decide", cookie, map[string]any{"code": started["code"]}, nil, http.StatusBadRequest},
		{"cross-site form body", "decide", cookie, approve, func(r *http.Request) { r.Header.Set("Content-Type", "text/plain") }, http.StatusForbidden},
		{"sibling subdomain", "decide", cookie, approve, func(r *http.Request) { r.Header.Set("Sec-Fetch-Site", "same-site") }, http.StatusForbidden},
		{"GET", "decide", cookie, approve, func(r *http.Request) { r.Method = http.MethodGet }, http.StatusMethodNotAllowed},
		{"unknown action", "nope", cookie, nil, nil, http.StatusNotFound},
	}
	for _, c := range cases {
		if rec, _ := linkPost(t, srv, c.action, c.cookie, c.body, c.mutate); rec.Code != c.want {
			t.Errorf("%s: status %d, want %d", c.name, rec.Code, c.want)
		}
	}
	// None of the refused attempts may have approved the request.
	if _, polled := linkPost(t, srv, "poll", "", map[string]any{"secret": started["secret"]}, nil); polled["status"] != "pending" {
		t.Fatalf("status after refusals = %v, want pending", polled["status"])
	}

	off := false
	srv.cfg.WebAuthn = &serverconfig.WebAuthnConfig{Enabled: &off}
	if rec, _ := linkPost(t, srv, "start", "", nil, nil); rec.Code != http.StatusNotFound {
		t.Errorf("disabled: status %d, want 404", rec.Code)
	}
}

func TestApprovalPagesCannotBeFramed(t *testing.T) {
	srv := linkServer(t)
	for path, want := range map[string]string{"/admin/link": "DENY", "/admin/LINK/": "DENY", "/admin/approve-device": "DENY", "/admin/login": ""} {
		rec := httptest.NewRecorder()
		srv.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, path, nil))
		if got := rec.Header().Get("X-Frame-Options"); got != want {
			t.Errorf("%s: X-Frame-Options = %q, want %q", path, got, want)
		}
	}
}
