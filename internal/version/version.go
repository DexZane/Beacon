package version

import "fmt"

// Version, Commit, and BuildDate are injected at build time via -ldflags -X.
var (
	Version   = "dev"
	Commit    = "none"
	BuildDate = "unknown"
)

// String formats the standard version banner for a Beacon binary.
func String(binaryName string) string {
	return fmt.Sprintf("%s %s (commit %s, built %s)", binaryName, Version, Commit, BuildDate)
}
