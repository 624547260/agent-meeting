"""打包双架构 Mac 实验启动器；只复制明确列出的程序文件，不包含本机数据。"""
import os
import json
from pathlib import Path
import shutil
import subprocess
import plistlib
import zipfile


def package():
    """检查运行时后生成原生启动壳和可分享压缩包。"""
    root = Path(__file__).resolve().parent.parent
    paths = [os.environ.get(name) for name in
             ('MEETING_NODE_ARM64', 'MEETING_NODE_X64', 'MEETING_NODE_LICENSE')]
    if not all(path and Path(path).is_file() for path in paths):
        raise SystemExit('请提供两个架构的 Node 可执行文件与 Node LICENSE 路径')
    version = json.loads((root / 'package.json').read_text())['version']
    output = root / f'dist-v{version}-mac'
    output.mkdir(exist_ok=True)
    app = output / '同桌实验版.app'
    if app.exists():
        shutil.rmtree(app)
    subprocess.run(['/usr/bin/osacompile', '-o', str(app),
                    str(root / 'scripts/launcher.applescript')], check=True)
    resources = app / 'Contents/Resources'
    program = resources / 'app'
    program.mkdir()
    for name in ('server.mjs', 'package.json'):
        shutil.copy2(root / name, program / name)
    for name in ('lib', 'public', 'bin'):
        shutil.copytree(root / name, program / name)
    copy_resources(root, resources, paths)
    update_plist(app, version)
    subprocess.run(['/usr/bin/codesign', '--force', '--deep', '--sign', '-', str(app)], check=True)
    shutil.copy2(root / 'README.md', output / '使用说明.md')
    archive = output / f'同桌-Codex会议实验版-v{version}-Mac.zip'
    with zipfile.ZipFile(archive, 'w', zipfile.ZIP_DEFLATED, compresslevel=6) as bundle:
        for path in sorted(app.rglob('*')):
            bundle.write(path, path.relative_to(output))
        for name in ('使用说明.md',):
            bundle.write(output / name, name)
    print(archive)


def copy_resources(root, resources, paths):
    """复制各芯片运行时，保留可执行权限和许可文本。"""
    for source, target in zip(paths, ('node-arm64', 'node-x64', 'NODE-LICENSE.txt')):
        shutil.copy2(source, resources / target)
    for name in ('node-arm64', 'node-x64'):
        (resources / name).chmod(0o755)
    shutil.copy2(root / 'scripts/launch.mjs', resources / 'launch.mjs')
    shutil.copy2(root / 'scripts/start.sh', resources / 'start.sh')
    (resources / 'start.sh').chmod(0o755)


def update_plist(app, version):
    """设置稳定标识和中文显示名称，不申请额外系统权限。"""
    path = app / 'Contents/Info.plist'
    with path.open('rb') as stream:
        info = plistlib.load(stream)
    info.update(CFBundleIdentifier='local.codex.meeting.experiment',
                CFBundleName='同桌实验版', CFBundleDisplayName='同桌实验版',
                CFBundleShortVersionString=version, CFBundleVersion='16',
                LSMinimumSystemVersion='13.0')
    with path.open('wb') as stream:
        plistlib.dump(info, stream)


if __name__ == '__main__':
    package()
