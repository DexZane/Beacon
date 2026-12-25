package api

import (
	"context"
	"net/http"
	"sync"

	"beacon/internal/protocol"
)

type requestAuthCacheKey struct{}

// requestAuthCache stores per-request authentication lookup results in r.Context()
// so middleware, auth guards, and handlers never repeat SQLite auth queries within
// the same HTTP request. It is never shared across requests.
type requestAuthCache struct {
	mu sync.Mutex

	sessionLoaded bool
	sessionCookie string
	sessionActor  string
	sessionHash   string
	sessionOK     bool

	bearerLoaded bool
	bearerRaw    string
	bearerToken  *protocol.APIToken
	bearerErr    error
}

func withRequestAuthCache(r *http.Request) *http.Request {
	if getRequestAuthCache(r) != nil {
		return r
	}
	return r.WithContext(context.WithValue(r.Context(), requestAuthCacheKey{}, &requestAuthCache{}))
}

func getRequestAuthCache(r *http.Request) *requestAuthCache {
	if r == nil {
		return nil
	}
	cache, _ := r.Context().Value(requestAuthCacheKey{}).(*requestAuthCache)
	return cache
}
