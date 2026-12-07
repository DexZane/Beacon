package webui

import (
	"embed"
	"io/fs"
)

//go:embed all:dist
var rawDistFS embed.FS

// DistFS 返回内嵌的前端 SPA 构建产物文件系统（用于单二进制零依赖部署）。
func DistFS() fs.FS {
	sub, err := fs.Sub(rawDistFS, "dist")
	if err != nil {
		return nil
	}
	return sub
}
