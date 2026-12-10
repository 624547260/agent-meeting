-- Mac 原生启动壳：后台启动本地服务，失败时显示中文提示。
try
  set launcherPath to POSIX path of (path to resource "start.sh")
  do shell script "/bin/bash " & quoted form of launcherPath
on error errorMessage
  display dialog errorMessage with title "同桌连接器" buttons {"知道了"} default button "知道了" with icon caution
end try
