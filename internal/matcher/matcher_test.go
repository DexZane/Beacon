package matcher

import (
	"testing"

	"beacon/internal/protocol"
)

func TestMatches(t *testing.T) {
	cases := []struct {
		name  string
		group string
		tags  []string
		sel   protocol.SelectorRule
		want  bool
	}{
		{
			name:  "empty selector matches all",
			group: "prod",
			tags:  []string{"asia"},
			sel:   protocol.SelectorRule{},
			want:  true,
		},
		{
			name:  "group match only",
			group: "prod",
			tags:  []string{"eu"},
			sel:   protocol.SelectorRule{Groups: []string{"staging", "prod"}},
			want:  true,
		},
		{
			name:  "group mismatch",
			group: "dev",
			tags:  []string{"asia"},
			sel:   protocol.SelectorRule{Groups: []string{"prod"}},
			want:  false,
		},
		{
			name:  "group and tag intersection match",
			group: "prod",
			tags:  []string{"asia", "bgp"},
			sel:   protocol.SelectorRule{Groups: []string{"prod"}, Tags: []string{"edge", "bgp"}},
			want:  true,
		},
		{
			name:  "group matches but tag misses",
			group: "prod",
			tags:  []string{"eu"},
			sel:   protocol.SelectorRule{Groups: []string{"prod"}, Tags: []string{"asia"}},
			want:  false,
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			if got := Matches(tc.group, tc.tags, tc.sel); got != tc.want {
				t.Fatalf("Matches() = %v, want %v", got, tc.want)
			}
		})
	}
}
