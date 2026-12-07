package main

import "beacon/internal/version"

func versionString() string {
	return version.String("beacon-agent")
}
