//go:build windows

package collector

import (
	"os/exec"
	"time"
)

// configureExtScriptCmd sets a bounded wait delay after cancellation on Windows.
func configureExtScriptCmd(cmd *exec.Cmd) {
	cmd.WaitDelay = 500 * time.Millisecond
}
