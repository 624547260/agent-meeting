#!/bin/bash
# 为两种Mac芯片编译文档工具，安装包用户无需安装Swift或开发工具。
set -eu
project_dir="$(cd "$(dirname "$0")/.." && pwd)"
mkdir -p "$project_dir/bin"
/usr/bin/swiftc "$project_dir/native/DocumentTool.swift" -O -target arm64-apple-macos13.0 -o "$project_dir/bin/document-tool-arm64"
/usr/bin/swiftc "$project_dir/native/DocumentTool.swift" -O -target x86_64-apple-macos13.0 -o "$project_dir/bin/document-tool-x64"
