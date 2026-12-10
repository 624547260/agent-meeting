/** 从人类发言中匹配完整的已登记姓名，邮箱和代码块不触发点名。 */
export function mentions(value, members = []) {
  if (typeof value !== 'string') throw new Error('发言内容必须是文字');
  const input = value.replace(/```[\s\S]*?```/g, '').replace(/`[^`]*`/g, '');
  const names = [...members].sort((a, b) => b.name.length - a.name.length);
  const result = new Set();
  for (const match of input.matchAll(/(^|[\s，。；：、！？（(])@/gu)) {
    const rest = input.slice(match.index + match[0].length);
    const member = names.find(item => rest.startsWith(item.name) &&
      (!rest[item.name.length] || /[\s，。；：、！？）),:;!?]/u.test(rest[item.name.length])));
    if (!member) throw new Error(`未找到被点名成员：@${rest.split(/[\s，。；：、！？]/u)[0].slice(0, 40)}`);
    result.add(member.id);
  }
  return [...result];
}
