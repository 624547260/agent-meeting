"""按明确文件清单打包Windows连接器，不读取用户账号、会议和其他项目。"""
import hashlib
import json
import os
from pathlib import Path
import shutil
import struct
import zipfile


def require_x64_binary(path):
    """检查Windows PE架构，防止把Mac运行时或错误架构装入包内。"""
    if not path.is_file():
        raise SystemExit('缺少Windows运行时或文档工具二进制')
    data = path.read_bytes()
    if len(data) < 64 or data[:2] != b'MZ':
        raise SystemExit('Windows二进制不是有效PE文件')
    offset = struct.unpack_from('<I', data, 60)[0]
    if offset + 6 > len(data) or data[offset:offset + 4] != b'PE\0\0' or struct.unpack_from('<H', data, offset + 4)[0] != 0x8664:
        raise SystemExit('首版需要Windows x64二进制')


def copy_tools(root, target, modules):
    """复制固定转换工具、中文字体和Windows原生依赖，排除开发机依赖。"""
    for name in ('@resvg/resvg-js-win32-x64-msvc/resvgjs.win32-x64-msvc.node',
                 '@napi-rs/canvas-win32-x64-msvc/skia.win32-x64-msvc.node'):
        require_x64_binary(modules / name)
    source = root / 'native/windows-tools'
    target.mkdir(parents=True)
    for name in ('document.mjs', 'package.json', 'package-lock.json', 'NotoSansCJKsc-Regular.otf', 'FONT-LICENSE.txt'):
        if not (source / name).is_file():
            raise SystemExit('文档工具、锁定依赖或中文字体缺失')
        shutil.copy2(source / name, target / name)
    shutil.copytree(modules, target / 'node_modules')


def write_notices(modules, output):
    """收集随包第三方软件名称、版本及许可文本，不把运行时依赖下载留给用户。"""
    notices = []
    for metadata in sorted(modules.rglob('package.json')):
        data = json.loads(metadata.read_text())
        if not data.get('name') or not data.get('version'):
            continue
        notices.append(f"{data['name']} {data['version']} ({data.get('license', 'see package license')})")
        licenses = [p for p in metadata.parent.iterdir() if p.is_file() and p.name.lower().startswith(('license', 'licence', 'copying', 'notice'))]
        for license_file in licenses:
            notices.append(license_file.read_text(errors='replace'))
    output.write_text('\n\n'.join(notices), encoding='utf-8')


def package():
    """从已校验的Node和npm ci依赖构建便携ZIP，附带文件哈希清单。"""
    root = Path(__file__).resolve().parent.parent
    version = json.loads((root / 'package.json').read_text())['version']
    node = Path(os.environ.get('MEETING_NODE_WINDOWS', ''))
    license_file = Path(os.environ.get('MEETING_NODE_LICENSE', ''))
    modules = Path(os.environ.get('MEETING_WINDOWS_MODULES', ''))
    if not license_file.is_file() or not modules.is_dir():
        raise SystemExit('请提供MEETING_NODE_WINDOWS、MEETING_NODE_LICENSE、MEETING_WINDOWS_MODULES')
    require_x64_binary(node)
    output = root / f'dist-v{version}-windows'
    output.mkdir(exist_ok=True)
    folder = output / 'Tongzhuo-Codex-Windows'
    if folder.exists():
        shutil.rmtree(folder)
    app = folder / 'app'
    app.mkdir(parents=True)
    for name in ('server.mjs', 'package.json'):
        shutil.copy2(root / name, app / name)
    for name in ('lib', 'public'):
        shutil.copytree(root / name, app / name)
    copy_tools(root, app / 'native/windows-tools', modules)
    (app / 'native/find-codex.ps1').write_text((root / 'native/find-codex.ps1').read_text(), encoding='utf-8-sig')
    shutil.copy2(node, folder / 'node.exe')
    shutil.copy2(license_file, folder / 'NODE-LICENSE.txt')
    shutil.copy2(root / 'scripts/windows-launch.mjs', folder / 'windows-launch.mjs')
    (folder / 'start-windows.ps1').write_text((root / 'scripts/start-windows.ps1').read_text(), encoding='utf-8-sig')
    (folder / '启动同桌.cmd').write_bytes((root / 'scripts/start-windows.cmd').read_text().replace('\r\n', '\n').replace('\n', '\r\n').encode('utf-8'))
    shutil.copy2(root / 'README-Windows.md', folder / '使用说明.txt')
    write_notices(modules, folder / 'THIRD-PARTY-NOTICES.txt')
    hashes = {str(p.relative_to(folder)).replace('\\', '/'): hashlib.sha256(p.read_bytes()).hexdigest()
              for p in sorted(folder.rglob('*')) if p.is_file()}
    (folder / 'SHA256SUMS.json').write_text(json.dumps(hashes, ensure_ascii=False, indent=2), encoding='utf-8')
    archive = output / f'Tongzhuo-Codex-v{version}-Windows-x64.zip'
    with zipfile.ZipFile(archive, 'w', zipfile.ZIP_DEFLATED, compresslevel=6) as bundle:
        for path in sorted(folder.rglob('*')):
            if path.is_file():
                bundle.write(path, path.relative_to(output))
    print(archive)
    print('SHA256', hashlib.sha256(archive.read_bytes()).hexdigest())


if __name__ == '__main__':
    package()
