//go:build windows

package collector

import (
	"fmt"
	"os"
)

// verifyExtScriptSecurity checks that an external collector script is a regular file
// and not a symlink on Windows.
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
	return nil
}
