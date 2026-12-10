import path from 'node:path';

/** 必须指定完整项目子目录，拒绝盘符根、相对路径和Windows当前盘根路径。 */
export function projectPath(value, paths = path) {
  if (typeof value !== 'string' || !value.trim() || !paths.isAbsolute(value)) return false;
  const normalized = paths.resolve(value);
  if (normalized === paths.parse(normalized).root) return false;
  return paths.sep !== '\\' || /^[a-z]:[\\/]/i.test(value) || /^\\\\[^\\]+\\[^\\]+\\.+/.test(value);
}

/** 为一位参会者创建权限配置，仅开放原项目和本场会议目录。 */
export function meetingPermissions(project, shared, id, paths = path) {
  if (![project, shared].every(value => projectPath(value, paths)))
    throw new Error('权限目录必须是明确的绝对路径，不能使用磁盘根目录');
  const profile = `meeting_${String(id).replace(/[^a-zA-Z0-9_]/g, '').slice(0, 45)}`;
  return { profile, config: { default_permissions: profile, permissions: { [profile]: {
    description: '同桌会议项目和文件目录', filesystem: { ':root': 'deny', ':minimal': 'read',
      [project]: 'write', [shared]: 'read', [paths.join(shared, 'uploads')]: 'read',
      [paths.join(shared, 'outputs')]: 'write', [paths.join(shared, 'tmp')]: 'read' }, network: { enabled: false },
  } }, 'shell_environment_policy.inherit': 'core' } };
}

/** 将内部配置转成安全的TOML参数，不通过shell解释。 */
export function toml(value) {
  if (typeof value === 'string') return JSON.stringify(value);
  if (typeof value === 'boolean' || typeof value === 'number') return String(value);
  if (value && typeof value === 'object' && !Array.isArray(value))
    return `{ ${Object.entries(value).map(([key, item]) => `${JSON.stringify(key)} = ${toml(item)}`).join(', ')} }`;
  throw new Error('不支持的权限配置值');
}
