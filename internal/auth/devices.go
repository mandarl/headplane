package auth

import (
	"crypto/aes"
	"crypto/cipher"
	"crypto/rand"
	"crypto/sha256"
	"database/sql"
	"encoding/base64"
	"errors"
	"fmt"
	"time"
)

// DismissedWarnings returns the keys of the warnings marked as fine.
func (s *Service) DismissedWarnings() ([]string, error) {
	rows, err := s.db.Query(`SELECT key FROM dismissed_warnings ORDER BY key`)
	if err != nil {
		return nil, fmt.Errorf("auth: list dismissed warnings: %w", err)
	}
	defer rows.Close()
	out := []string{}
	for rows.Next() {
		var k string
		if err := rows.Scan(&k); err != nil {
			return nil, err
		}
		out = append(out, k)
	}
	return out, rows.Err()
}

// DismissWarning marks a warning as fine, or brings it back.
func (s *Service) DismissWarning(key string, dismissed bool, by string) error {
	var err error
	if dismissed {
		_, err = s.db.Exec(`INSERT INTO dismissed_warnings (key, dismissed_by, dismissed_at)
			VALUES (?, ?, ?) ON CONFLICT(key) DO NOTHING`, key, by, time.Now().Unix())
	} else {
		_, err = s.db.Exec(`DELETE FROM dismissed_warnings WHERE key = ?`, key)
	}
	if err != nil {
		return fmt.Errorf("auth: dismiss warning: %w", err)
	}
	return nil
}

// ErrNotPaired means no usable pairing is stored for a device.
var ErrNotPaired = errors.New("auth: device is not paired")

// deviceCipher seals pairing tokens with a key derived from the cookie
// secret, so a copy of the database alone does not control anyone's phone.
func (s *Service) deviceCipher() (cipher.AEAD, error) {
	k := sha256.Sum256([]byte("headplane managed device token\x00" + s.secret))
	block, err := aes.NewCipher(k[:])
	if err != nil {
		return nil, err
	}
	return cipher.NewGCM(block)
}

// SaveManagedDevice stores (or replaces) the pairing with a device.
func (s *Service) SaveManagedDevice(nodeKey, token, class, by string) error {
	gcm, err := s.deviceCipher()
	if err != nil {
		return err
	}
	nonce := make([]byte, gcm.NonceSize())
	if _, err := rand.Read(nonce); err != nil {
		return err
	}
	sealed := base64.StdEncoding.EncodeToString(gcm.Seal(nonce, nonce, []byte(token), []byte(nodeKey)))
	_, err = s.db.Exec(`INSERT INTO managed_devices (node_key, token, device_class, paired_by, paired_at)
		VALUES (?, ?, ?, ?, ?)
		ON CONFLICT(node_key) DO UPDATE SET token = excluded.token,
			device_class = excluded.device_class, paired_by = excluded.paired_by,
			paired_at = excluded.paired_at`, nodeKey, sealed, class, by, time.Now().Unix())
	if err != nil {
		return fmt.Errorf("auth: save managed device: %w", err)
	}
	return nil
}

// ManagedDeviceToken returns the token for a paired device. A token that no
// longer opens (the cookie secret changed) counts as not paired.
func (s *Service) ManagedDeviceToken(nodeKey string) (string, error) {
	var sealed string
	err := s.db.QueryRow(`SELECT token FROM managed_devices WHERE node_key = ?`, nodeKey).Scan(&sealed)
	if errors.Is(err, sql.ErrNoRows) {
		return "", ErrNotPaired
	}
	if err != nil {
		return "", fmt.Errorf("auth: read managed device: %w", err)
	}
	gcm, err := s.deviceCipher()
	if err != nil {
		return "", err
	}
	raw, err := base64.StdEncoding.DecodeString(sealed)
	if err != nil || len(raw) < gcm.NonceSize() {
		return "", ErrNotPaired
	}
	plain, err := gcm.Open(nil, raw[:gcm.NonceSize()], raw[gcm.NonceSize():], []byte(nodeKey))
	if err != nil {
		return "", ErrNotPaired
	}
	return string(plain), nil
}

// ForgetManagedDevice removes the pairing with a device.
func (s *Service) ForgetManagedDevice(nodeKey string) error {
	_, err := s.db.Exec(`DELETE FROM managed_devices WHERE node_key = ?`, nodeKey)
	if err != nil {
		return fmt.Errorf("auth: forget managed device: %w", err)
	}
	return nil
}
