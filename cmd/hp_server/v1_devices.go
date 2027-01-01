package main

// Things the agent does to one device: pinging it, sending it a file and
// managing its TailSocks. All of it goes through the agent's control socket
// (internal/agentctl) and only runs when someone asks for it.

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"strings"
	"time"

	"github.com/tale/headplane/internal/agentctl"
	"github.com/tale/headplane/internal/auth"
	"github.com/tale/headplane/internal/hsapi"
)

// maxSendFile bounds one Taildrop upload.
const maxSendFile = 2 << 30

type deviceRequest struct {
	p       *auth.Principal
	ctl     *agentctl.Client
	nodeKey string
}

// principalName is how a principal is named in the "by" columns.
func principalName(p *auth.Principal) string {
	if p.Kind == "api_key" {
		return p.DisplayName
	}
	return p.Subject
}

// serveDevices routes /api/v1/devices/{id}/...
func (s *Server) serveDevices(w http.ResponseWriter, r *http.Request, rest string) {
	id, op, _ := strings.Cut(rest, "/")
	type route struct {
		method, op string
		handle     func(http.ResponseWriter, *http.Request, deviceRequest)
	}
	routes := []route{
		{http.MethodPost, "ping", s.devicePing},
		{http.MethodGet, "file", s.deviceFileTarget},
		{http.MethodPut, "file", s.deviceSendFile},
		{http.MethodGet, "manage", s.deviceManage},
		{http.MethodGet, "manage/log", s.deviceLog},
		{http.MethodPost, "manage/pair", s.devicePair},
		{http.MethodPost, "manage/unpair", s.deviceUnpair},
		{http.MethodPost, "manage/exit-node", s.deviceChange("/v1/exit-node")},
		{http.MethodPost, "manage/setting", s.deviceChange("/v1/settings")},
		{http.MethodPost, "manage/action", s.deviceChange("/v1/actions")},
		{http.MethodPost, "manage/confirm", s.deviceChange("/v1/confirm")},
	}
	known := false
	for _, rt := range routes {
		if rt.op != op {
			continue
		}
		known = true
		if rt.method != r.Method {
			continue
		}
		if d, ok := s.deviceFor(w, r, id, op == "ping"); ok {
			rt.handle(w, r, d)
		}
		return
	}
	if known {
		writeError(w, http.StatusMethodNotAllowed, "Method not allowed.")
		return
	}
	writeError(w, http.StatusNotFound, "Not found.")
}

// deviceFor authenticates the request and resolves the device. Looking
// (readOnly) needs permission to see machines, everything else permission to
// manage this one.
func (s *Server) deviceFor(w http.ResponseWriter, r *http.Request, id string, readOnly bool) (d deviceRequest, ok bool) {
	api, p, err := s.hsClientFor(r)
	if err != nil {
		if err == errNeedAuth {
			writeError(w, http.StatusUnauthorized, "Authentication required.")
		} else {
			writeError(w, http.StatusInternalServerError, "No Headscale API key is configured for this session.")
		}
		return d, false
	}
	nodes, _, err := s.liveSnapshots(r.Context(), api)
	if err != nil {
		writeAPIError(w, err)
		return d, false
	}
	var node hsapi.Node
	for _, n := range nodes {
		if strOf(n["id"]) == id {
			node = n
			break
		}
	}
	if node == nil {
		writeError(w, http.StatusNotFound, "Machine not found.")
		return d, false
	}
	allowed := s.authSvc.CanManageNode(p, ptrOrNil(hsapi.NodeUserID(node)))
	if readOnly {
		allowed = allowed || s.authSvc.Can(p, auth.CapReadMachines)
	}
	if !allowed {
		writeError(w, http.StatusForbidden, "You do not have permission to act on this machine")
		return d, false
	}
	mgr, reason := s.agentManager()
	if mgr == nil {
		writeError(w, http.StatusConflict, "This needs the Headplane agent: "+reason)
		return d, false
	}
	return deviceRequest{p: p, ctl: mgr.Control(), nodeKey: strOf(node["nodeKey"])}, true
}

func (s *Server) writeAgentError(w http.ResponseWriter, err error) {
	var refusal *agentctl.Error
	switch {
	case errors.As(err, &refusal):
		writeError(w, refusal.Status, refusal.Message)
	case errors.Is(err, agentctl.ErrUnavailable):
		writeError(w, http.StatusServiceUnavailable, "The Headplane agent is not ready. Try again in a moment.")
	default:
		s.logger.Warn("agent request failed", "error", err)
		writeError(w, http.StatusBadGateway, "The Headplane agent did not finish the request.")
	}
}

func (s *Server) devicePing(w http.ResponseWriter, r *http.Request, d deviceRequest) {
	ctx, cancel := context.WithTimeout(r.Context(), 45*time.Second)
	defer cancel()
	res, err := d.ctl.Ping(ctx, d.nodeKey)
	if err != nil {
		s.writeAgentError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, res)
}

func (s *Server) deviceFileTarget(w http.ResponseWriter, r *http.Request, d deviceRequest) {
	ctx, cancel := context.WithTimeout(r.Context(), 10*time.Second)
	defer cancel()
	targets, err := d.ctl.FileTargets(ctx)
	if err != nil {
		s.writeAgentError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"accepts":  containsStr(targets.NodeKeys, d.nodeKey),
		"maxBytes": int64(maxSendFile),
	})
}

// deviceSendFile streams the request body to the device. Nothing is kept:
// the browser's upload runs at the speed the device takes it.
func (s *Server) deviceSendFile(w http.ResponseWriter, r *http.Request, d deviceRequest) {
	if r.ContentLength < 0 {
		writeError(w, http.StatusLengthRequired, "The file's size is not known.")
		return
	}
	if r.ContentLength > maxSendFile {
		writeError(w, http.StatusRequestEntityTooLarge, "Files can be 2 GB at most.")
		return
	}
	if err := d.ctl.SendFile(r.Context(), d.nodeKey, r.URL.Query().Get("name"), r.ContentLength, r.Body); err != nil {
		s.writeAgentError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}

// ask sends one request to the device's TailSocks. A nil answer means the
// failure has been written.
func (s *Server) ask(w http.ResponseWriter, r *http.Request, d deviceRequest, in agentctl.ManageRequest) *agentctl.ManageResponse {
	in.NodeKey = d.nodeKey
	ctx, cancel := context.WithTimeout(r.Context(), 15*time.Second)
	defer cancel()
	res, err := d.ctl.Manage(ctx, in)
	if err != nil {
		s.writeAgentError(w, err)
		return nil
	}
	return &res
}

// writeDeviceRefusal turns a TailSocks refusal into something a person can
// act on. The body keeps the device's own word in `code`.
func (s *Server) writeDeviceRefusal(w http.ResponseWriter, d deviceRequest, res *agentctl.ManageResponse) {
	var told struct {
		Error        string `json:"error"`
		Message      string `json:"message"`
		After        int64  `json:"after"`
		AttemptsLeft *int   `json:"attemptsLeft"`
	}
	_ = json.Unmarshal(res.Body, &told)
	status, msg := http.StatusConflict, "TailSocks on the device could not do that."
	switch {
	case res.Status == 0:
		status, told.Error, msg = http.StatusGatewayTimeout, "unreachable", res.Error
	case res.Status == http.StatusUnauthorized:
		// Revoked or expired on the device: the token is of no use any more.
		if err := s.authSvc.ForgetManagedDevice(d.nodeKey); err != nil {
			s.logger.Warn("could not forget a managed device", "error", err)
		}
		told.Error, msg = "not_paired", "The device no longer accepts this pairing. Pair it again."
	case told.Error == "wrong":
		msg = "That is not the code on the device."
	case told.Error == "locked":
		msg = "Too many wrong codes. Show a new code on the device."
	case told.Error == "closed", told.Error == "used":
		msg = "The device is not showing a pairing code. Show a new one and try again."
	case told.Error == "not_allowed":
		msg = "The device does not let Headplane pair with it."
	case told.Error == "full":
		msg = "The device is already paired with as many others as it allows."
	case told.Error == "needs_full":
		msg = "Turn on Full control in TailSocks on the device first."
	case told.Error == "files_closed":
		msg = "Turn on network access to files in TailSocks on the device first."
	case told.Error == "guard_pending":
		msg = "Another change is still waiting to be confirmed."
	case told.Error == "too_early":
		msg = "The change has not had time to take effect yet."
	case told.Error == "slow_down":
		msg = "Too many requests. Wait a few seconds."
	case res.Status == http.StatusGatewayTimeout:
		msg = "TailSocks has not answered. The change may still be applied, so check it before trying again."
	case res.Status == http.StatusServiceUnavailable:
		msg = "TailSocks on the device is busy. Nothing was changed."
	case told.Message != "":
		msg = told.Message
	}
	writeJSON(w, status, map[string]any{
		"error": msg, "code": told.Error, "after": told.After, "attemptsLeft": told.AttemptsLeft,
	})
}

// deviceManage is the management page's data: what the device offers and,
// once paired, its state.
func (s *Server) deviceManage(w http.ResponseWriter, r *http.Request, d deviceRequest) {
	token, err := s.authSvc.ManagedDeviceToken(d.nodeKey)
	if errors.Is(err, auth.ErrNotPaired) {
		res := s.ask(w, r, d, agentctl.ManageRequest{Method: http.MethodGet, Path: "/v1/hello"})
		if res == nil {
			return
		}
		var hello struct {
			App     string `json:"app"`
			NodeID  string `json:"nodeId"`
			Name    string `json:"name"`
			Pairing bool   `json:"pairing"`
		}
		offered := res.Status == http.StatusOK && json.Unmarshal(res.Body, &hello) == nil &&
			hello.App == "tailsocks" && hello.NodeID == res.PeerID
		writeJSON(w, http.StatusOK, map[string]any{
			"paired": false, "offered": offered, "showingCode": offered && hello.Pairing,
		})
		return
	}
	if err != nil {
		writeError(w, http.StatusInternalServerError, "Could not read the stored pairing.")
		return
	}

	out := map[string]any{"paired": true, "offered": true}
	for _, part := range []struct{ key, path string }{
		{"status", "/v1/status"}, {"exitNodes", "/v1/exit-nodes"}, {"settings", "/v1/settings"},
	} {
		res := s.ask(w, r, d, agentctl.ManageRequest{Method: http.MethodGet, Path: part.path, Token: token})
		if res == nil {
			return
		}
		if res.Status == http.StatusOK {
			out[part.key] = res.Body
			continue
		}
		if part.key == "status" {
			if res.Status == 0 {
				// Still paired, just not there right now.
				writeJSON(w, http.StatusOK, map[string]any{"paired": true, "offered": false, "unreachable": res.Error})
				return
			}
			s.writeDeviceRefusal(w, d, res)
			return
		}
		out[part.key] = nil
	}
	writeJSON(w, http.StatusOK, out)
}

func (s *Server) devicePair(w http.ResponseWriter, r *http.Request, d deviceRequest) {
	code := strings.ReplaceAll(formStr(readJSONBody(r), "code"), " ", "")
	if len(code) != 6 || strings.Trim(code, "0123456789") != "" {
		writeError(w, http.StatusBadRequest, "The code is six digits.")
		return
	}
	raw, _ := json.Marshal(map[string]string{"code": code})
	res := s.ask(w, r, d, agentctl.ManageRequest{Method: http.MethodPost, Path: "/v1/pair", Body: raw})
	if res == nil {
		return
	}
	if res.Status != http.StatusOK {
		s.writeDeviceRefusal(w, d, res)
		return
	}
	var paired struct {
		Token  string `json:"token"`
		Class  string `json:"class"`
		NodeID string `json:"nodeId"`
	}
	if json.Unmarshal(res.Body, &paired) != nil || paired.Token == "" || paired.NodeID != res.PeerID {
		writeError(w, http.StatusBadGateway, "The device's answer made no sense.")
		return
	}
	if err := s.authSvc.SaveManagedDevice(d.nodeKey, paired.Token, paired.Class, principalName(d.p)); err != nil {
		s.logger.Error("could not store a pairing", "error", err)
		writeError(w, http.StatusInternalServerError, "The device paired, but Headplane could not store it. Remove the pairing on the device and try again.")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"class": paired.Class})
}

// tokenFor returns the device's token, writing the failure when there is none.
func (s *Server) tokenFor(w http.ResponseWriter, d deviceRequest) (string, bool) {
	token, err := s.authSvc.ManagedDeviceToken(d.nodeKey)
	if err != nil {
		writeJSON(w, http.StatusConflict, map[string]any{"error": "This device is not paired.", "code": "not_paired"})
		return "", false
	}
	return token, true
}

// deviceUnpair forgets the pairing here even if the device cannot be told.
func (s *Server) deviceUnpair(w http.ResponseWriter, r *http.Request, d deviceRequest) {
	token, ok := s.tokenFor(w, d)
	if !ok {
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 15*time.Second)
	defer cancel()
	res, err := d.ctl.Manage(ctx, agentctl.ManageRequest{NodeKey: d.nodeKey, Method: http.MethodPost, Path: "/v1/unpair", Token: token})
	told := err == nil && (res.Status == http.StatusOK || res.Status == http.StatusUnauthorized)
	if err := s.authSvc.ForgetManagedDevice(d.nodeKey); err != nil {
		writeError(w, http.StatusInternalServerError, "Could not remove the pairing.")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"deviceTold": told})
}

// deviceChange passes a change on. The device rejects unknown fields, so
// only the ones each request has are picked out of the body.
func (s *Server) deviceChange(path string) func(http.ResponseWriter, *http.Request, deviceRequest) {
	return func(w http.ResponseWriter, r *http.Request, d deviceRequest) {
		in := readJSONBody(r)
		out := map[string]any{}
		switch path {
		case "/v1/exit-node":
			out["id"] = formStr(in, "id")
		case "/v1/settings":
			out["key"], out["value"] = formStr(in, "key"), formStr(in, "value")
		case "/v1/actions":
			out["action"] = formStr(in, "action")
		case "/v1/confirm":
			out["id"] = formStr(in, "id")
		}
		// The page asks for a guard where the device offers one: the device
		// then undoes the change unless it is confirmed within a minute.
		if (path == "/v1/exit-node" || path == "/v1/settings") && formStr(in, "guard") == "true" {
			out["guard"] = true
		}
		token, ok := s.tokenFor(w, d)
		if !ok {
			return
		}
		raw, _ := json.Marshal(out)
		res := s.ask(w, r, d, agentctl.ManageRequest{Method: http.MethodPost, Path: path, Token: token, Body: raw})
		if res == nil {
			return
		}
		if res.Status != http.StatusOK {
			s.writeDeviceRefusal(w, d, res)
			return
		}
		writeJSON(w, http.StatusOK, res.Body)
	}
}

func (s *Server) deviceLog(w http.ResponseWriter, r *http.Request, d deviceRequest) {
	token, ok := s.tokenFor(w, d)
	if !ok {
		return
	}
	res := s.ask(w, r, d, agentctl.ManageRequest{Method: http.MethodGet, Path: "/v1/diag/log", Token: token})
	if res == nil {
		return
	}
	if res.Status != http.StatusOK {
		s.writeDeviceRefusal(w, d, res)
		return
	}
	writeJSON(w, http.StatusOK, res.Body)
}

func (s *Server) dismissedWarnings() []string {
	keys, err := s.authSvc.DismissedWarnings()
	if err != nil {
		s.logger.Warn("could not read dismissed warnings", "error", err)
		return []string{}
	}
	return keys
}

func (s *Server) handleDismissWarning(w http.ResponseWriter, r *http.Request) {
	p := s.requirePrincipal(w, r)
	if p == nil {
		return
	}
	if !s.authSvc.Can(p, auth.CapWriteMachines) {
		writeError(w, http.StatusForbidden, "You do not have permission to dismiss warnings.")
		return
	}
	body := readJSONBody(r)
	key := formStr(body, "key")
	if key == "" || len(key) > 300 {
		writeError(w, http.StatusBadRequest, "Missing `key`.")
		return
	}
	if err := s.authSvc.DismissWarning(key, formStr(body, "dismissed") != "false", principalName(p)); err != nil {
		writeError(w, http.StatusInternalServerError, "Could not save that.")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}
