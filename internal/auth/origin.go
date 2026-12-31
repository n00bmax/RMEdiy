package auth

import (
	"github.com/n00bmax/RMEdiy/internal/config"
	"github.com/n00bmax/RMEdiy/internal/httpjson"
	"net/http"
	"net/url"
	"strings"
)

/* framePolicy publishes who may put the console in an iframe.
 *
 * It wraps the whole router rather than the page routes, because the frame
 * is only the start: once the page is framed it fetches app.js and opens the
 * websocket, and a policy that covered the document alone would be a policy
 * with holes in it.
 *
 * With no frame_ancestors configured it sends nothing at all, which is what
 * a browser reads as "anyone may frame this" and is how RMEdiy has always
 * behaved - adding a default here would break every wall display that is
 * already embedding the console.
 */
func FramePolicy(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if ancestors := config.Current().Auth.FrameAncestors; len(ancestors) > 0 {
			w.Header().Set("Content-Security-Policy",
				"frame-ancestors "+strings.Join(ancestors, " "))
		}
		next.ServeHTTP(w, r)
	})
}

// fromAnotherSite says whether another website's page made this request.
// Browsers send Sec-Fetch-Site only to https and loopback addresses, so on a
// plain LAN address the Origin is all there is to go by.
func fromAnotherSite(r *http.Request) bool {
	if site := r.Header.Get("Sec-Fetch-Site"); site != "" {
		return site == "cross-site"
	}
	return !SameOrigin(r)
}

func SameOrigin(r *http.Request) bool {
	origin := r.Header.Get("Origin")
	if origin == "" {
		return true // not a browser, or nothing it would object to
	}
	u, err := url.Parse(origin)
	return err == nil && u.Host != "" && (strings.EqualFold(u.Host, r.Host) || strings.EqualFold(u.Host, r.Header.Get("X-Forwarded-Host")))
}

// sameSiteWrites refuses a change that another website's page asks for.
// This machine is usually a trusted address, so without it any page open in
// its browser could post to RMEdiy. Browsers set Sec-Fetch-Site themselves and
// a page cannot alter it; other programs do not send it and are not affected.
func SameSiteWrites(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		writes := r.Method != http.MethodGet && r.Method != http.MethodHead && r.Method != http.MethodOptions
		// The one GET that changes the device, kept for old clients.
		writes = writes || strings.HasPrefix(r.URL.Path, "/metercolor/")
		if writes && fromAnotherSite(r) {
			httpjson.Error(w, http.StatusForbidden, "changes requested by another website are refused")
			return
		}
		// No request is larger than a batch of writes. Handlers that expect
		// less say so themselves.
		r.Body = http.MaxBytesReader(w, r.Body, httpjson.MaxBody)
		next.ServeHTTP(w, r)
	})
}
