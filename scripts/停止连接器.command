#!/bin/bash
# 停止自有连接器；正在回答时拒绝停止，避免静默丢失回答。
reply=$(/usr/bin/curl -sS --max-time 5 -X POST -H 'X-Meeting-Local: 1' -H 'Content-Type: application/json' -d '{}' http://127.0.0.1:4319/api/local/stop 2>&1)
if [[ "$reply" == *'"ok":true'* ]]; then
  echo '连接器已停止。下次双击同桌实验版即可重新启动。'
else
  echo "未能停止或连接器未运行：$reply"
fi
echo '按回车关闭窗口。'
read -r
