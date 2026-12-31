// Package console serves the web page, and keeps what open pages report about themselves.
package console

import (
	"bytes"
	"compress/gzip"
	"crypto/sha256"
	"encoding/hex"
	"io/fs"
	"net/http"
	"path"
	"regexp"
	"sort"
	"strings"
	"sync"

	"github.com/julienschmidt/httprouter"
)

// webFiles is the console's web_static folder. The main package embeds it, because a
// package can only embed what lies under it.
var Files fs.FS

/* Cache busting for the console's own assets.
 *
 * app.js and styles.css used to go out with no ETag, no Last-Modified and no
 * Cache-Control at all. A response with no validators and no directive is not
 * "do not cache" - browsers are free to apply heuristic freshness and serve
 * it from disk without asking, which they do. The practical effect was that a
 * rebuilt binary could serve new code that the open page never fetched, so a
 * fix looked like it had done nothing, or worse, like it had made things
 * slower. Debugging a renderer against a stale copy of it wastes a lot of
 * time.
 *
 * So each asset is hashed at startup, index.html's references are rewritten
 * to app.js?v=<hash>, and the hashed URLs are cached hard. A changed build is
 * a changed URL, which no cache can get wrong. The HTML itself carries an
 * ETag and must revalidate, which costs one conditional request.
 */

var (
	assetOnce    sync.Once
	assetHashes  = map[string]string{}
	assetVersion string
)

var assetRefPattern = regexp.MustCompile(`(src|href)="/?((?:js/|css/)?[\w.-]+\.(?:js|css))"`)

func hashAssets() {
	assetOnce.Do(func() {
		// Walk rather than list: the device pictures live in web_static/img,
		// and a ReadDir loop would hand ReadFile a directory, fail, and skip
		// the whole folder - so a changed image would not move the build id
		// and open pages would not notice it.
		_ = fs.WalkDir(Files, "web_static", func(p string, d fs.DirEntry, err error) error {
			if err != nil || d.IsDir() {
				return nil
			}
			data, err := fs.ReadFile(Files, p)
			if err != nil {
				return nil
			}
			sum := sha256.Sum256(data)
			assetHashes[strings.TrimPrefix(p, "web_static/")] = hex.EncodeToString(sum[:])[:12]
			return nil
		})
		// The build identity has to cover every console file, not just
		// app.js. An index.html-only change - moving the script tag, adding
		// a control - left assetVersion untouched, so open pages never
		// noticed and never self-healed: exactly the staleness this is here
		// to prevent. Hash the per-file hashes, in a stable order.
		names := make([]string, 0, len(assetHashes))
		for name := range assetHashes {
			names = append(names, name)
		}
		sort.Strings(names)
		combined := sha256.New()
		for _, name := range names {
			combined.Write([]byte(name + ":" + assetHashes[name] + "\n"))
		}
		assetVersion = hex.EncodeToString(combined.Sum(nil))[:12]
	})
}

// AssetVersion is the hash of the console's app.js, so a page can report
// which build it is running and a mismatch is obvious rather than suspected.
func AssetVersion() string {
	hashAssets()
	return assetVersion
}

func WebIndex(w http.ResponseWriter, r *http.Request, _ httprouter.Params) {
	serveWebAsset(w, r, "index.html")
}

func WebAsset(w http.ResponseWriter, r *http.Request, _ httprouter.Params) {
	serveWebAsset(w, r, path.Base(r.URL.Path))
}

// WebScript and WebStyle serve the console's modules, one file per part of it.
func WebScript(w http.ResponseWriter, r *http.Request, _ httprouter.Params) {
	serveWebAsset(w, r, "js/"+path.Base(r.URL.Path))
}

func WebStyle(w http.ResponseWriter, r *http.Request, _ httprouter.Params) {
	serveWebAsset(w, r, "css/"+path.Base(r.URL.Path))
}

// WebImage serves the device pictures. path.Base is what keeps the name from
// escaping the folder; the rest of the tree is reached through its own route.
func WebImage(w http.ResponseWriter, r *http.Request, _ httprouter.Params) {
	serveWebAsset(w, r, "img/"+path.Base(r.URL.Path))
}

func serveWebAsset(w http.ResponseWriter, r *http.Request, name string) {
	hashAssets()

	data, err := fs.ReadFile(Files, "web_static/"+name)
	if err != nil {
		http.Error(w, "not found", http.StatusNotFound)
		return
	}

	isHTML := strings.HasSuffix(name, ".html")
	if isHTML {
		// Point the page at the hashed URLs of this build.
		data = assetRefPattern.ReplaceAllFunc(data, func(match []byte) []byte {
			parts := assetRefPattern.FindSubmatch(match)
			if len(parts) != 3 {
				return match
			}
			file := string(parts[2])
			hash, ok := assetHashes[file]
			if !ok {
				return match
			}
			return []byte(string(parts[1]) + `="/` + file + `?v=` + hash + `"`)
		})
		// Hand the page the build identity explicitly.
		//
		// It used to infer it from the ?v= on its own <script>, which was
		// app.js's hash. Once assetVersion became a hash over every console
		// file those two stopped being the same string, so the page compared
		// app.js's hash against the combined one, never matched, and warned
		// about staleness permanently - a self-heal that could not heal.
		data = bytes.Replace(data, []byte("<html"),
			[]byte(`<html data-build="`+assetVersion+`"`), 1)
	}

	switch {
	case strings.HasSuffix(name, ".css"):
		w.Header().Set("Content-Type", "text/css; charset=utf-8")
	case strings.HasSuffix(name, ".js"):
		w.Header().Set("Content-Type", "application/javascript; charset=utf-8")
	case strings.HasSuffix(name, ".png"):
		w.Header().Set("Content-Type", "image/png")
	case strings.HasSuffix(name, ".webp"):
		w.Header().Set("Content-Type", "image/webp")
	case strings.HasSuffix(name, ".webmanifest"):
		w.Header().Set("Content-Type", "application/manifest+json")
	case strings.HasSuffix(name, ".json"):
		w.Header().Set("Content-Type", "application/json")
	case strings.HasSuffix(name, ".svg"):
		w.Header().Set("Content-Type", "image/svg+xml")
	default:
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
	}

	// A hashed request can be cached hard, because the URL changes with the
	// content. Everything else must revalidate; the ETag keeps that to a 304.
	sum := sha256.Sum256(data)
	tag := hex.EncodeToString(sum[:])[:16]
	if !strings.HasSuffix(name, ".png") && !strings.HasSuffix(name, ".webp") {
		w.Header().Set("Vary", "Accept-Encoding")
		if strings.Contains(r.Header.Get("Accept-Encoding"), "gzip") {
			data = gzipped(tag, data)
			tag += "-gz"
			w.Header().Set("Content-Encoding", "gzip")
		}
	}
	etag := `"` + tag + `"`
	w.Header().Set("ETag", etag)
	if !isHTML && r.URL.Query().Get("v") != "" {
		w.Header().Set("Cache-Control", "public, max-age=31536000, immutable")
	} else {
		w.Header().Set("Cache-Control", "no-cache")
	}

	if match := r.Header.Get("If-None-Match"); match != "" && strings.Contains(match, etag) {
		w.WriteHeader(http.StatusNotModified)
		return
	}
	_, _ = w.Write(data)
}

// gzipped compresses an asset once per build and keeps the result. The console
// is about 800 KB of text, which matters on a phone and not at all on loopback.
var gzipCache sync.Map

func gzipped(key string, data []byte) []byte {
	if hit, ok := gzipCache.Load(key); ok {
		return hit.([]byte)
	}
	var buf bytes.Buffer
	zw, _ := gzip.NewWriterLevel(&buf, gzip.BestCompression)
	_, _ = zw.Write(data)
	_ = zw.Close()
	gzipCache.Store(key, buf.Bytes())
	return buf.Bytes()
}
