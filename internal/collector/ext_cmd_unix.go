//go:build !windows

package collector

import (
	"errors"
	"os/exec"
	"syscall"
	"time"
)

// configureExtScriptCmd puts collector scripts in their own process group so
// timing out kills forked child processes instead of leaving stdout/stderr open.
func configureExtScriptCmd(cmd *exec.Cmd) {
	cmd.SysProcAttr = &syscall.SysProcAttr{Setpgid: true}
	cmd.WaitDelay = 500 * time.Millisecond
	cmd.Cancel = func() error {
		if cmd.Process == nil {
			return nil
		}
		err := syscall.Kill(-cmd.Process.Pid, syscall.SIGKILL)
		if errors.Is(err, syscall.ESRCH) {
			return nil
		}
		return err
	}
}
