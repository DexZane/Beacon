package api

import (
	"encoding/json"
	"net/http"

	"beacon/internal/protocol"
)

func writeOK[T any](w http.ResponseWriter, status int, data T) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(protocol.ApiResponse[T]{
		OK:    true,
		Data:  data,
		Error: nil,
	})
}

func writeErr(w http.ResponseWriter, status int, code protocol.ErrorCode, msg string, field ...string) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	apiErr := &protocol.ApiError{
		Code:    code,
		Message: msg,
	}
	if len(field) > 0 {
		apiErr.Field = field[0]
	}
	_ = json.NewEncoder(w).Encode(protocol.ApiResponse[any]{
		OK:    false,
		Data:  nil,
		Error: apiErr,
	})
}
