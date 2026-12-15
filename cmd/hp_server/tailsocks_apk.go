package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"path"
	"path/filepath"
	"strings"
	"sync"
	"time"
)

// TailSocks APK hosting. With `tailsocks.release_repo` set, Headplane mirrors
// that GitHub repository's TailSocks releases so a phone can install the app
// from Headplane and TailSocks can check Headplane for updates:
//
//	GET {base}/api/tailsocks/releases         the newest releases, GitHub's shape
//	GET {base}/api/tailsocks/releases/latest  the newest release that is not a pre-release
//	GET {base}/api/tailsocks/apk/<name>       one APK of those releases
//	GET {base}/api/tailsocks/latest.apk       redirects to the newest APK for ?abi=
//
// The answers keep GitHub's release JSON so the app reads them with the parser
// it already has; only browser_download_url changes, to a path on Headplane.
// APKs are downloaded once, on first request, into <data_path>/tailsocks/<tag>/.
// The routes are public: a phone fetches them before it is on the tailnet, and
// they serve nothing that is not already public on GitHub.

const (
	tailsocksPrefix       = "/api/tailsocks"
	tailsocksCacheFor     = 10 * time.Minute
	tailsocksMaxReleases  = 10
	tailsocksMaxAPKBytes  = 256 << 20
	tailsocksDefaultABI   = "arm64-v8a"
	tailsocksAPKMediaType = "application/vnd.android.package-archive"
)

type tsAsset struct {
	Name string `json:"name"`
	URL  string `json:"browser_download_url"`
	Size int64  `json:"size"`
}

type tsRelease struct {
	Tag        string    `json:"tag_name"`
	Name       string    `json:"name"`
	Body       string    `json:"body"`
	Prerelease bool      `json:"prerelease"`
	Draft      bool      `json:"draft"`
	Published  string    `json:"published_at"`
	Assets     []tsAsset `json:"assets"`
}

type tailsocksMirror struct {
	repo    string
	dir     string
	apiBase string
	client  *http.Client
	now     func() time.Time

	mu        sync.Mutex
	releases  []tsRelease
	fetchedAt time.Time

	// One download at a time: the files are large and the host is small.
	dlMu sync.Mutex
}

func newTailsocksMirror(repo, dataPath string) *tailsocksMirror {
	return &tailsocksMirror{
		repo:    repo,
		dir:     filepath.Join(dataPath, "tailsocks"),
		apiBase: "https://api.github.com",
		client:  &http.Client{Timeout: 5 * time.Minute},
		now:     time.Now,
	}
}

// list returns the published releases, newest first, from GitHub or from the
// copy fetched in the last few minutes. A failed fetch falls back to the last
// good copy, so GitHub being down does not take the downloads with it.
func (m *tailsocksMirror) list(ctx context.Context) ([]tsRelease, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.releases != nil && m.now().Sub(m.fetchedAt) < tailsocksCacheFor {
		return m.releases, nil
	}
	fresh, err := m.fetch(ctx)
	if err != nil {
		if m.releases != nil {
			return m.releases, nil
		}
		return nil, err
	}
	m.releases, m.fetchedAt = fresh, m.now()
	return fresh, nil
}

func (m *tailsocksMirror) fetch(ctx context.Context) ([]tsRelease, error) {
	ctx, cancel := context.WithTimeout(ctx, 15*time.Second)
	defer cancel()
	url := fmt.Sprintf("%s/repos/%s/releases?per_page=%d", m.apiBase, m.repo, tailsocksMaxReleases)
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, url, nil)
	if err != nil {
		return nil, err
	}
	req.Header.Set("Accept", "application/vnd.github+json")
	res, err := m.client.Do(req)
	if err != nil {
		return nil, err
	}
	defer res.Body.Close()
	if res.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("github: %s", res.Status)
	}
	var all []tsRelease
	if err := json.NewDecoder(io.LimitReader(res.Body, 8<<20)).Decode(&all); err != nil {
		return nil, fmt.Errorf("github: %w", err)
	}
	out := make([]tsRelease, 0, len(all))
	for _, r := range all {
		if r.Draft || !safeName(r.Tag) {
			continue
		}
		apks := r.Assets[:0:0]
		for _, a := range r.Assets {
			if strings.HasSuffix(strings.ToLower(a.Name), ".apk") && safeName(a.Name) {
				apks = append(apks, a)
			}
		}
		r.Assets = apks
		out = append(out, r)
	}
	return out, nil
}

// safeName keeps a tag or file name usable as one path segment.
func safeName(name string) bool {
	return name != "" && name != "." && name != ".." && !strings.ContainsAny(name, `/\`) && path.Base(name) == name
}

// latest is GitHub's /releases/latest: the newest release that is not a
// pre-release.
func latestRelease(releases []tsRelease) *tsRelease {
	for i := range releases {
		if !releases[i].Prerelease {
			return &releases[i]
		}
	}
	return nil
}

// apkFor picks a release's APK for a device ABI the way TailSocks does:
// the one named for it, else the universal one, else any.
func apkFor(r *tsRelease, abi string) *tsAsset {
	var universal, first *tsAsset
	for i := range r.Assets {
		a := &r.Assets[i]
		if first == nil {
			first = a
		}
		if abi != "" && strings.Contains(strings.ToLower(a.Name), "-"+strings.ToLower(abi)+"-") {
			return a
		}
		if universal == nil && strings.Contains(strings.ToLower(a.Name), "universal") {
			universal = a
		}
	}
	if universal != nil {
		return universal
	}
	return first
}

// rewrite points a release's downloads at Headplane.
func (s *Server) tailsocksRewrite(r tsRelease) tsRelease {
	assets := make([]tsAsset, len(r.Assets))
	for i, a := range r.Assets {
		a.URL = s.basename + tailsocksPrefix + "/apk/" + a.Name
		assets[i] = a
	}
	r.Assets = assets
	return r
}

func (s *Server) handleTailsocks(w http.ResponseWriter, r *http.Request, rest string) {
	m := s.tailsocks
	if m == nil || (r.Method != http.MethodGet && r.Method != http.MethodHead) {
		s.notFound(w)
		return
	}
	releases, err := m.list(r.Context())
	if err != nil {
		s.logger.Warn("tailsocks: cannot list releases", "repo", m.repo, "error", err)
		writeJSON(w, http.StatusBadGateway, map[string]any{"error": "TailSocks releases are unavailable."})
		return
	}

	switch {
	case rest == "/releases":
		out := make([]tsRelease, len(releases))
		for i, rel := range releases {
			out[i] = s.tailsocksRewrite(rel)
		}
		w.Header().Set("Cache-Control", "no-cache")
		writeJSON(w, http.StatusOK, out)

	case rest == "/releases/latest":
		latest := latestRelease(releases)
		if latest == nil {
			writeJSON(w, http.StatusNotFound, map[string]any{"error": "No TailSocks release yet."})
			return
		}
		w.Header().Set("Cache-Control", "no-cache")
		writeJSON(w, http.StatusOK, s.tailsocksRewrite(*latest))

	case rest == "/latest.apk":
		latest := latestRelease(releases)
		var asset *tsAsset
		if latest != nil {
			abi := r.URL.Query().Get("abi")
			if abi == "" {
				abi = tailsocksDefaultABI
			}
			asset = apkFor(latest, abi)
		}
		if asset == nil {
			s.notFound(w)
			return
		}
		w.Header().Set("Cache-Control", "no-cache")
		w.Header().Set("Location", s.basename+tailsocksPrefix+"/apk/"+asset.Name)
		w.WriteHeader(http.StatusFound)

	case strings.HasPrefix(rest, "/apk/"):
		name := strings.TrimPrefix(rest, "/apk/")
		for i := range releases {
			for j := range releases[i].Assets {
				if releases[i].Assets[j].Name == name {
					s.serveTailsocksAPK(w, r, &releases[i], &releases[i].Assets[j], releases)
					return
				}
			}
		}
		s.notFound(w)

	default:
		s.notFound(w)
	}
}

func (s *Server) serveTailsocksAPK(w http.ResponseWriter, r *http.Request, rel *tsRelease, a *tsAsset, all []tsRelease) {
	m := s.tailsocks
	file, err := m.ensure(r.Context(), rel.Tag, a)
	if err != nil {
		s.logger.Warn("tailsocks: cannot download APK", "name", a.Name, "error", err)
		writeJSON(w, http.StatusBadGateway, map[string]any{"error": "The APK could not be downloaded."})
		return
	}
	m.prune(all)
	f, err := os.Open(file)
	if err != nil {
		s.notFound(w)
		return
	}
	defer f.Close()
	info, err := f.Stat()
	if err != nil {
		s.notFound(w)
		return
	}
	w.Header().Set("Content-Type", tailsocksAPKMediaType)
	w.Header().Set("Content-Disposition", fmt.Sprintf(`attachment; filename="%s"`, a.Name))
	w.Header().Set("Cache-Control", "public, max-age=86400, immutable")
	http.ServeContent(w, r, a.Name, info.ModTime(), f)
}

// ensure returns the path of the APK on disk, downloading it first if needed.
func (m *tailsocksMirror) ensure(ctx context.Context, tag string, a *tsAsset) (string, error) {
	dst := filepath.Join(m.dir, tag, a.Name)
	if info, err := os.Stat(dst); err == nil && (a.Size == 0 || info.Size() == a.Size) {
		return dst, nil
	}
	m.dlMu.Lock()
	defer m.dlMu.Unlock()
	if info, err := os.Stat(dst); err == nil && (a.Size == 0 || info.Size() == a.Size) {
		return dst, nil
	}
	if a.Size > tailsocksMaxAPKBytes {
		return "", errors.New("APK too large")
	}
	if !strings.HasPrefix(a.URL, "https://") {
		return "", errors.New("APK URL is not https")
	}
	if err := os.MkdirAll(filepath.Dir(dst), 0o755); err != nil {
		return "", err
	}

	// Detached from the request: a phone that gives up should not leave a
	// half-written file behind for the next one.
	dlCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 5*time.Minute)
	defer cancel()
	req, err := http.NewRequestWithContext(dlCtx, http.MethodGet, a.URL, nil)
	if err != nil {
		return "", err
	}
	res, err := m.client.Do(req)
	if err != nil {
		return "", err
	}
	defer res.Body.Close()
	if res.StatusCode != http.StatusOK {
		return "", fmt.Errorf("github: %s", res.Status)
	}
	tmp, err := os.CreateTemp(filepath.Dir(dst), ".download-*")
	if err != nil {
		return "", err
	}
	defer os.Remove(tmp.Name())
	n, err := io.Copy(tmp, io.LimitReader(res.Body, tailsocksMaxAPKBytes+1))
	if cerr := tmp.Close(); err == nil {
		err = cerr
	}
	if err != nil {
		return "", err
	}
	if n > tailsocksMaxAPKBytes || (a.Size > 0 && n != a.Size) {
		return "", fmt.Errorf("APK size %d, expected %d", n, a.Size)
	}
	if err := os.Rename(tmp.Name(), dst); err != nil {
		return "", err
	}
	return dst, nil
}

// prune removes the downloads of releases that are no longer listed.
func (m *tailsocksMirror) prune(current []tsRelease) {
	keep := map[string]bool{}
	for _, r := range current {
		keep[r.Tag] = true
	}
	entries, err := os.ReadDir(m.dir)
	if err != nil {
		return
	}
	for _, e := range entries {
		if e.IsDir() && !keep[e.Name()] {
			_ = os.RemoveAll(filepath.Join(m.dir, e.Name()))
		}
	}
}
