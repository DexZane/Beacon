//go:build !windows

package main

import (
	"os"
	"syscall"
)

func reexecSelf(execPath string, args []string) error {
	return syscall.Exec(execPath, args, os.Environ())
}
