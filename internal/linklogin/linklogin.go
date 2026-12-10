// Package linklogin holds the in-flight "sign in with another phone"
// requests. A signed-out device starts a request and shows its code as a QR;
// a signed-in device opens the code, compares the number, and approves; the
// first device then claims a session.
//
// Two independent secrets keep the roles apart. The code (in the QR) only
// lets a signed-in user view and decide the request. The poll secret never
// leaves the requesting device and is the only way to claim the session, so
// photographing the QR does not let a bystander steal the sign-in.
//
// State is in memory and single-instance, like passkey ceremony challenges.
package linklogin

import (
	"crypto/rand"
	"encoding/base64"
	"errors"
	"fmt"
	"math/big"
	"sync"
	"time"

	"github.com/tale/headplane/internal/auth"
)

// TTL bounds how long a request can be approved and claimed.
const TTL = 2 * time.Minute

// maxPending caps memory use: starting a request needs no authentication.
const maxPending = 256

// maxUserAgent bounds the attacker-controlled description we keep.
const maxUserAgent = 256

var (
	// ErrNotFound covers unknown, expired, and already-used requests.
	ErrNotFound = errors.New("linklogin: unknown or expired request")
	// ErrBusy means too many requests are pending.
	ErrBusy = errors.New("linklogin: too many pending requests")
)

// Status is what the requesting device sees when it polls.
type Status string

const (
	StatusPending  Status = "pending"
	StatusApproved Status = "approved"
	StatusDenied   Status = "denied"
)

// Started is returned to the requesting device.
type Started struct {
	Code   string // goes in the QR
	Secret string // stays on the requesting device
	Number string // shown on both devices
}

// Details is what the approving device is shown.
type Details struct {
	Number    string
	UserAgent string
	ExpiresAt time.Time
}

type request struct {
	code      string
	secret    string
	number    string
	userAgent string
	expires   time.Time
	status    Status
	approver  *auth.Principal
}

// Store holds pending requests. The zero value is not usable; use NewStore.
type Store struct {
	mu       sync.Mutex
	byCode   map[string]*request
	bySecret map[string]*request
	now      func() time.Time
}

func NewStore() *Store {
	return &Store{
		byCode:   map[string]*request{},
		bySecret: map[string]*request{},
		now:      time.Now,
	}
}

// Start creates a pending request.
func (s *Store) Start(userAgent string) (Started, error) {
	code, err := randomToken()
	if err != nil {
		return Started{}, err
	}
	secret, err := randomToken()
	if err != nil {
		return Started{}, err
	}
	n, err := rand.Int(rand.Reader, big.NewInt(90))
	if err != nil {
		return Started{}, fmt.Errorf("linklogin: no randomness: %w", err)
	}
	if len(userAgent) > maxUserAgent {
		userAgent = userAgent[:maxUserAgent]
	}

	s.mu.Lock()
	defer s.mu.Unlock()
	now := s.now()
	for _, r := range s.byCode {
		if !now.Before(r.expires) {
			s.remove(r)
		}
	}
	if len(s.byCode) >= maxPending {
		return Started{}, ErrBusy
	}
	r := &request{
		code:      code,
		secret:    secret,
		number:    fmt.Sprint(n.Int64() + 10),
		userAgent: userAgent,
		expires:   now.Add(TTL),
		status:    StatusPending,
	}
	s.byCode[code] = r
	s.bySecret[secret] = r
	return Started{Code: code, Secret: secret, Number: r.number}, nil
}

// Get returns the details of an undecided request.
func (s *Store) Get(code string) (Details, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	r := s.live(s.byCode[code])
	if r == nil || r.status != StatusPending {
		return Details{}, ErrNotFound
	}
	return Details{Number: r.number, UserAgent: r.userAgent, ExpiresAt: r.expires}, nil
}

// Decide approves or denies an undecided request, once.
func (s *Store) Decide(code string, approver *auth.Principal, approve bool) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	r := s.live(s.byCode[code])
	if r == nil || r.status != StatusPending {
		return ErrNotFound
	}
	if approve {
		r.status = StatusApproved
		r.approver = approver
	} else {
		r.status = StatusDenied
	}
	return nil
}

// Claim reports a request's status. A decided request is removed, so an
// approval yields its approver exactly once.
func (s *Store) Claim(secret string) (Status, *auth.Principal, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	r := s.live(s.bySecret[secret])
	if r == nil {
		return "", nil, ErrNotFound
	}
	if r.status != StatusPending {
		s.remove(r)
	}
	return r.status, r.approver, nil
}

// Cancel drops a request when the requesting device gives up on it.
func (s *Store) Cancel(secret string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if r := s.bySecret[secret]; r != nil {
		s.remove(r)
	}
}

// live returns r unless it is nil or expired. Callers hold mu.
func (s *Store) live(r *request) *request {
	if r == nil {
		return nil
	}
	if !s.now().Before(r.expires) {
		s.remove(r)
		return nil
	}
	return r
}

func (s *Store) remove(r *request) {
	delete(s.byCode, r.code)
	delete(s.bySecret, r.secret)
}

func randomToken() (string, error) {
	raw := make([]byte, 32)
	if _, err := rand.Read(raw); err != nil {
		return "", fmt.Errorf("linklogin: no randomness: %w", err)
	}
	return base64.RawURLEncoding.EncodeToString(raw), nil
}
