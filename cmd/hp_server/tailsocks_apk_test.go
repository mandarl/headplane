package main

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"sync/atomic"
	"testing"
)

// fakeGitHub serves two releases of owner/tailsocks: v2.0.0-beta.1 (a
// pre-release, listed first) and v1.0.0, each with an arm64 and a universal APK.
func fakeGitHub(t *testing.T) (*httptest.Server, *atomic.Int32, *atomic.Int32) {
	t.Helper()
	var lists, downloads atomic.Int32
	var gh *httptest.Server
	gh = httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/repos/owner/tailsocks/releases":
			lists.Add(1)
			apk := func(tag, abi string) map[string]any {
				name := fmt.Sprintf("TailSocks-%s-%s-release.apk", tag, abi)
				return map[string]any{"name": name, "size": len(name), "browser_download_url": gh.URL + "/dl/" + name}
			}
			_ = json.NewEncoder(w).Encode([]map[string]any{
				{"tag_name": "v2.0.0-beta.1", "prerelease": true, "assets": []any{apk("v2.0.0-beta.1", "arm64-v8a")}},
				{"tag_name": "v1.0.0", "assets": []any{
					apk("v1.0.0", "arm64-v8a"), apk("v1.0.0", "universal"),
					map[string]any{"name": "notes.txt", "browser_download_url": gh.URL + "/dl/notes.txt"},
				}},
				{"tag_name": "v0.9.0", "draft": true},
			})
		default:
			downloads.Add(1)
			// The body is the file's own name, so its size matches the listing.
			_, _ = w.Write([]byte(filepath.Base(r.URL.Path)))
		}
	}))
	t.Cleanup(gh.Close)
	return gh, &lists, &downloads
}

func tailsocksServer(t *testing.T) (*Server, *atomic.Int32, *atomic.Int32, string) {
	t.Helper()
	gh, lists, downloads := fakeGitHub(t)
	srv := testServer(t)
	data := t.TempDir()
	srv.tailsocks = newTailsocksMirror("owner/tailsocks", data)
	srv.tailsocks.apiBase = gh.URL
	srv.tailsocks.client = gh.Client()
	return srv, lists, downloads, data
}

func get(srv *Server, target string) *httptest.ResponseRecorder {
	rec := httptest.NewRecorder()
	srv.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, target, nil))
	return rec
}

func TestTailsocksOffWithoutRepo(t *testing.T) {
	srv := testServer(t)
	if rec := get(srv, "/admin/api/tailsocks/releases/latest"); rec.Code != http.StatusNotFound {
		t.Fatalf("status %d, want 404 when hosting is off", rec.Code)
	}
}

func TestTailsocksLatestSkipsPrereleases(t *testing.T) {
	srv, lists, _, _ := tailsocksServer(t)
	rec := get(srv, "/admin/api/tailsocks/releases/latest")
	if rec.Code != http.StatusOK {
		t.Fatalf("status %d: %s", rec.Code, rec.Body)
	}
	var rel tsRelease
	if err := json.Unmarshal(rec.Body.Bytes(), &rel); err != nil {
		t.Fatal(err)
	}
	if rel.Tag != "v1.0.0" {
		t.Fatalf("tag %q, want v1.0.0", rel.Tag)
	}
	if len(rel.Assets) != 2 {
		t.Fatalf("assets %v, want the two APKs only", rel.Assets)
	}
	want := "/admin/api/tailsocks/apk/TailSocks-v1.0.0-arm64-v8a-release.apk"
	if rel.Assets[0].URL != want {
		t.Fatalf("download URL %q, want %q", rel.Assets[0].URL, want)
	}

	// The list includes the beta and drops the draft, and comes from cache.
	rec = get(srv, "/admin/api/tailsocks/releases")
	var all []tsRelease
	if err := json.Unmarshal(rec.Body.Bytes(), &all); err != nil {
		t.Fatal(err)
	}
	if len(all) != 2 || all[0].Tag != "v2.0.0-beta.1" {
		t.Fatalf("releases %+v", all)
	}
	if lists.Load() != 1 {
		t.Fatalf("GitHub asked %d times, want 1 (cached)", lists.Load())
	}
}

func TestTailsocksLatestAPKRedirectsByABI(t *testing.T) {
	srv, _, _, _ := tailsocksServer(t)
	for abi, want := range map[string]string{
		"":          "TailSocks-v1.0.0-arm64-v8a-release.apk",
		"arm64-v8a": "TailSocks-v1.0.0-arm64-v8a-release.apk",
		"x86_64":    "TailSocks-v1.0.0-universal-release.apk",
	} {
		rec := get(srv, "/admin/api/tailsocks/latest.apk?abi="+abi)
		if rec.Code != http.StatusFound || rec.Header().Get("Location") != "/admin/api/tailsocks/apk/"+want {
			t.Errorf("abi %q: %d %q, want %s", abi, rec.Code, rec.Header().Get("Location"), want)
		}
	}
}

func TestTailsocksAPKDownloadsOnceAndPrunes(t *testing.T) {
	srv, _, downloads, data := tailsocksServer(t)
	stale := filepath.Join(data, "tailsocks", "v0.1.0")
	if err := os.MkdirAll(stale, 0o755); err != nil {
		t.Fatal(err)
	}

	name := "TailSocks-v1.0.0-arm64-v8a-release.apk"
	for i := 0; i < 2; i++ {
		rec := get(srv, "/admin/api/tailsocks/apk/"+name)
		if rec.Code != http.StatusOK {
			t.Fatalf("status %d: %s", rec.Code, rec.Body)
		}
		if rec.Body.String() != name || rec.Header().Get("Content-Type") != tailsocksAPKMediaType {
			t.Fatalf("body %q type %q", rec.Body, rec.Header().Get("Content-Type"))
		}
	}
	if downloads.Load() != 1 {
		t.Fatalf("downloaded %d times, want 1", downloads.Load())
	}
	if _, err := os.Stat(filepath.Join(data, "tailsocks", "v1.0.0", name)); err != nil {
		t.Fatalf("APK not kept on disk: %v", err)
	}
	if _, err := os.Stat(stale); !os.IsNotExist(err) {
		t.Fatalf("old release not pruned: %v", err)
	}
}

func TestTailsocksRefusesUnlistedFiles(t *testing.T) {
	srv, _, downloads, _ := tailsocksServer(t)
	for _, target := range []string{
		"/admin/api/tailsocks/apk/notes.txt",
		"/admin/api/tailsocks/apk/other.apk",
		"/admin/api/tailsocks/apk/..%2F..%2Fconfig.yaml",
	} {
		if rec := get(srv, target); rec.Code != http.StatusNotFound {
			t.Errorf("%s: status %d, want 404", target, rec.Code)
		}
	}
	if downloads.Load() != 0 {
		t.Fatalf("downloaded %d files, want none", downloads.Load())
	}
}
