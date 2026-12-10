// "Sign in with another phone" endpoints.
//
// Browsers decide for themselves whether to offer the WebAuthn cross-device
// QR, and Chrome on Android often doesn't. This is headplane's own version:
// the signed-out device shows a QR, a signed-in device approves it. It shares
// the webauthn.enabled switch with passkeys, which it complements.
package main

import (
	"errors"
	"fmt"
	"mime"
	"net/http"
	"strings"
	"time"

	"github.com/tale/headplane/internal/auth"
	"github.com/tale/headplane/internal/linklogin"
)

const linkExpiredMessage = "This sign-in request has expired or was already used."

// isSameOriginJSON guards state-changing link endpoints against CSRF. A
// forged approval would hand an attacker a session, and SameSite=Lax does not
// cover sibling subdomains. Requiring a JSON content type forces a CORS
// preflight, and Sec-Fetch-Site rejects anything but our own pages.
func isSameOriginJSON(r *http.Request) bool {
	if site := r.Header.Get("Sec-Fetch-Site"); site != "" && site != "same-origin" {
		return false
	}
	mt, _, err := mime.ParseMediaType(r.Header.Get("Content-Type"))
	return err == nil && mt == "application/json"
}

// serveLinkLogin dispatches /link-login/*. Secrets travel in bodies, never in
// URLs, so they stay out of proxy access logs.
func (s *Server) serveLinkLogin(w http.ResponseWriter, r *http.Request, action string) {
	var handler http.HandlerFunc
	switch action {
	case "start":
		handler = s.handleLinkStart
	case "poll":
		handler = s.handleLinkPoll
	case "cancel":
		handler = s.handleLinkCancel
	case "details":
		handler = s.handleLinkDetails
	case "decide":
		handler = s.handleLinkDecide
	}
	if handler == nil || !s.passkeyEnabled() {
		writeError(w, http.StatusNotFound, "Not found.")
		return
	}
	if r.Method != http.MethodPost {
		writeError(w, http.StatusMethodNotAllowed, "Method not allowed.")
		return
	}
	if !isSameOriginJSON(r) {
		writeError(w, http.StatusForbidden, "Cross-site request refused.")
		return
	}
	w.Header().Set("Cache-Control", "no-store")
	handler(w, r)
}

// handleLinkStart (unauthenticated) begins a request on the signed-out device.
func (s *Server) handleLinkStart(w http.ResponseWriter, r *http.Request) {
	started, err := s.linkLogins.Start(r.UserAgent())
	if errors.Is(err, linklogin.ErrBusy) {
		writeError(w, http.StatusTooManyRequests, "Too many sign-in requests are pending. Try again in a minute.")
		return
	}
	if err != nil {
		s.logger.Error("link login start failed", "component", "link-login", "error", err)
		writeError(w, http.StatusInternalServerError, "Could not start the sign-in request.")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"code":      started.Code,
		"secret":    started.Secret,
		"number":    started.Number,
		"expiresIn": int(linklogin.TTL.Seconds()),
	})
}

// handleLinkPoll (unauthenticated, needs the poll secret) reports the status
// and, once approved, issues the session cookie.
func (s *Server) handleLinkPoll(w http.ResponseWriter, r *http.Request) {
	status, approver, err := s.linkLogins.Claim(formStr(readJSONBody(r), "secret"))
	if err != nil {
		writeJSON(w, http.StatusOK, map[string]any{"status": "expired"})
		return
	}
	if status == linklogin.StatusApproved {
		setCookie, err := s.createLinkedSession(approver)
		if err != nil {
			s.logger.Error("link login: cannot create session", "component", "link-login", "error", err)
			writeError(w, http.StatusInternalServerError, "Could not sign in this device.")
			return
		}
		s.logger.Info("device signed in via another device", "component", "link-login", "kind", approver.Kind)
		w.Header().Set("Set-Cookie", setCookie)
	}
	writeJSON(w, http.StatusOK, map[string]any{"status": status})
}

// handleLinkCancel (unauthenticated, needs the poll secret) drops a request.
func (s *Server) handleLinkCancel(w http.ResponseWriter, r *http.Request) {
	s.linkLogins.Cancel(formStr(readJSONBody(r), "secret"))
	writeJSON(w, http.StatusOK, map[string]any{"success": true})
}

// handleLinkDetails (authenticated) describes the request to the approver.
func (s *Server) handleLinkDetails(w http.ResponseWriter, r *http.Request) {
	if s.requirePrincipal(w, r) == nil {
		return
	}
	details, err := s.linkLogins.Get(formStr(readJSONBody(r), "code"))
	if err != nil {
		writeError(w, http.StatusNotFound, linkExpiredMessage)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"number":    details.Number,
		"userAgent": details.UserAgent,
		"expiresIn": int(time.Until(details.ExpiresAt).Seconds()),
	})
}

// handleLinkDecide (authenticated) approves or denies the request.
func (s *Server) handleLinkDecide(w http.ResponseWriter, r *http.Request) {
	p := s.requirePrincipal(w, r)
	if p == nil {
		return
	}
	body := readJSONBody(r)
	approve, ok := body["approve"].(bool)
	if !ok {
		writeError(w, http.StatusBadRequest, "Missing decision.")
		return
	}
	if err := s.linkLogins.Decide(formStr(body, "code"), p, approve); err != nil {
		writeError(w, http.StatusNotFound, linkExpiredMessage)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"success": true})
}

// createLinkedSession signs the new device in as the approver, with the same
// kind of session. It never outlives the approver's own session: otherwise
// two devices could keep approving each other forever without anyone
// authenticating again, and an API-key session could outlast its key.
func (s *Server) createLinkedSession(p *auth.Principal) (string, error) {
	remaining := time.Until(time.Unix(p.ExpiresAt, 0))
	if remaining <= 0 {
		return "", errors.New("approver session expired")
	}
	profile := auth.CookieProfile{Name: p.ProfileName, Email: p.ProfileEmail, Username: p.ProfileUsername}
	switch p.Kind {
	case "api_key":
		return s.authSvc.CreateAPIKeySession(p.APIKey, p.DisplayName, remaining)
	case "oidc":
		// No ID token: signing out here must not end the approver's IdP session.
		return s.authSvc.CreateOidcSession(p.UserID, profile, nil, remaining)
	case "passkey":
		return s.authSvc.CreatePasskeySession(p.UserID, profile, remaining)
	default:
		return "", fmt.Errorf("unsupported session kind %q", p.Kind)
	}
}

// denyApprovalFraming stops other sites from overlaying the approval pages to
// trick a signed-in user into tapping Approve. The pages also refuse to
// render inside a frame, since the client router matches paths more loosely.
func (s *Server) denyApprovalFraming(w http.ResponseWriter, pathname string) {
	page := strings.TrimRight(pathname, "/")
	if strings.EqualFold(page, s.basename+"/link") ||
		strings.EqualFold(page, s.basename+"/approve-device") {
		w.Header().Set("X-Frame-Options", "DENY")
		w.Header().Set("Content-Security-Policy", "frame-ancestors 'none'")
	}
}
