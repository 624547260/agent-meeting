#!/bin/bash
# Mac双击入口：包内Node负责检查旧版、空闲升级和打开页面，不要求单独停止程序。
set -eu
resource_dir="$(cd "$(dirname "$0")" && pwd)"
export PATH="/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:$PATH"
export MEETING_HUB_URL="${MEETING_HUB_URL:-}"
case "$(uname -m)" in
  arm64) node_path="$resource_dir/node-arm64" ;;
  x86_64) node_path="$resource_dir/node-x64" ;;
  *) echo '这个芯片暂不支持'; exit 1 ;;
esac
if [ ! -x "$node_path" ] || [ ! -f "$resource_dir/launch.mjs" ]; then
  echo '启动文件不完整，请重新解压安装包'; exit 1
fi
umask 077
data_dir="${MEETING_DATA_DIR:-$HOME/Library/Application Support/CodexMeetingExperiment}"
if [[ "$data_dir" != /* ]] || [ -L "$data_dir" ]; then
  echo '本机数据目录无效，请保留现有文件后检查'; exit 1
fi
mkdir -p "$data_dir"
chmod 700 "$data_dir"
if [ -L "$data_dir/launch.lock" ] || [ ! -x /usr/bin/lockf ]; then
  echo '系统启动锁不可用，未停止旧连接器'; exit 1
fi
# 使用macOS内核锁并保留锁文件，进程退出自动释锁，不回收仍被其他启动器持有的锁。
if launch_output=$(/usr/bin/lockf -s -k -t 0 "$data_dir/launch.lock" "$node_path" "$resource_dir/launch.mjs" 2>&1); then
  exit 0
else
  launch_status=$?
fi
if [ "$launch_status" -eq 75 ]; then
  echo '连接器正在启动或升级，请稍候再打开'; exit 1
fi
echo "$launch_output"
exit "$launch_status"
