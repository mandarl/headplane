package linklogin

import (
	"errors"
	"testing"
	"time"

	"github.com/tale/headplane/internal/auth"
)

func start(t *testing.T, s *Store) Started {
	t.Helper()
	st, err := s.Start("test browser")
	if err != nil {
		t.Fatal(err)
	}
	return st
}

func TestApproveIsClaimedOnce(t *testing.T) {
	s := NewStore()
	st := start(t, s)
	if status, _, err := s.Claim(st.Secret); err != nil || status != StatusPending {
		t.Fatalf("before approval: %q, %v", status, err)
	}
	p := &auth.Principal{UserID: "u1"}
	if err := s.Decide(st.Code, p, true); err != nil {
		t.Fatal(err)
	}
	if err := s.Decide(st.Code, p, true); !errors.Is(err, ErrNotFound) {
		t.Fatalf("second decision: %v, want ErrNotFound", err)
	}
	status, got, err := s.Claim(st.Secret)
	if err != nil || status != StatusApproved || got != p {
		t.Fatalf("claim: %q, %v, %v", status, got, err)
	}
	if _, _, err := s.Claim(st.Secret); !errors.Is(err, ErrNotFound) {
		t.Fatalf("second claim: %v, want ErrNotFound", err)
	}
}

func TestCodeCannotClaim(t *testing.T) {
	s := NewStore()
	st := start(t, s)
	_ = s.Decide(st.Code, &auth.Principal{}, true)
	if _, _, err := s.Claim(st.Code); !errors.Is(err, ErrNotFound) {
		t.Fatalf("the QR code must not claim a session: %v", err)
	}
	if err := s.Decide(st.Secret, &auth.Principal{}, true); !errors.Is(err, ErrNotFound) {
		t.Fatalf("the poll secret must not approve: %v", err)
	}
}

func TestDenyAndCancel(t *testing.T) {
	s := NewStore()
	st := start(t, s)
	_ = s.Decide(st.Code, &auth.Principal{}, false)
	if status, p, err := s.Claim(st.Secret); err != nil || status != StatusDenied || p != nil {
		t.Fatalf("denied claim: %q, %v, %v", status, p, err)
	}
	st = start(t, s)
	s.Cancel(st.Secret)
	if _, err := s.Get(st.Code); !errors.Is(err, ErrNotFound) {
		t.Fatalf("cancelled request still visible: %v", err)
	}
}

func TestExpiryAndCap(t *testing.T) {
	s := NewStore()
	now := time.Now()
	s.now = func() time.Time { return now }
	st := start(t, s)
	_ = s.Decide(st.Code, &auth.Principal{}, true)
	for range maxPending - 1 {
		start(t, s)
	}
	if _, err := s.Start(""); !errors.Is(err, ErrBusy) {
		t.Fatalf("over the cap: %v, want ErrBusy", err)
	}
	now = now.Add(TTL)
	if _, _, err := s.Claim(st.Secret); !errors.Is(err, ErrNotFound) {
		t.Fatalf("an approved request must still expire: %v", err)
	}
	start(t, s) // expired entries no longer count toward the cap
	if len(s.byCode) != 1 || len(s.bySecret) != 1 {
		t.Fatalf("expired requests not pruned: %d, %d", len(s.byCode), len(s.bySecret))
	}
}
