//go:build !windows

package collector

import (
	"fmt"
	"os"
	"syscall"
)

// verifyExtScriptSecurity checks that an external collector script is a regular file
// (not a symlink), is not group- or world-writable, and is owned by root or the current UID.
func verifyExtScriptSecurity(path string) error {
	info, err := os.Lstat(path)
	if err != nil {
		return err
	}
	if info.Mode()&os.ModeSymlink != 0 {
		return fmt.Errorf("symlink not allowed: %s", path)
	}
	if !info.Mode().IsRegular() {
		return fmt.Errorf("not a regular file: %s", path)
	}
	perm := info.Mode().Perm()
	if perm&0o022 != 0 {
		return fmt.Errorf("insecure permissions %04o (group/world writable): %s", perm, path)
	}
	if st, ok := info.Sys().(*syscall.Stat_t); ok {
		euid := uint32(os.Geteuid())
		if st.Uid != 0 && st.Uid != euid {
			return fmt.Errorf("untrusted file owner uid=%d (expected 0 or %d): %s", st.Uid, euid, path)
		}
	}
	return nil
}
