/** 把常见 Git 英文报错翻译成一句可执行的中文；未命中时原样返回 */
export function translateError(raw: string): string {
  const msg = raw.trim()
  if (!msg) return raw
  const rule = (re: RegExp, out: (m: RegExpMatchArray) => string): string | null => {
    const m = msg.match(re)
    return m ? out(m) : null
  }
  const hits: (string | null)[] = [
    rule(/branch '([^']+)' is not fully merged/i, (m) => `分支 ${m[1]} 里还有没合并的提交，Git 拒绝直接删除。如果确认不再需要它，请先合并，或在终端执行 git branch -D ${m[1]} 强制删除`),
    rule(/cannot delete branch '?([^'\n]+?)'? checked out/i, (m) => `不能删除当前正在使用的分支 ${m[1]}，请先切换到其他分支`),
    rule(/not fully merged/i, () => '这个分支里还有没合并的提交，Git 拒绝直接删除'),
    rule(/non-fast-forward|Updates were rejected because the remote contains work|\[rejected\][^\n]*(fetch first|non-fast-forward)|failed to push some refs/i, () => '远端有你还未拉取的新提交，推送被拒绝。请先点右上角「拉取」，再推送'),
    rule(/Authentication failed|could not read Username|terminal prompts disabled|Permission denied \(publickey\)|Repository not found|HTTP Basic: Access denied|Invalid username or password|could not read Password/i, () => '无法通过远端身份验证：请检查 Git 凭据、SSH Key 或仓库地址是否正确'),
    rule(/No remote repository specified|does not appear to be a git repository|No such remote/i, () => '还没有配置远程仓库，无法抓取或拉取'),
    rule(/Could not resolve host|Failed to connect|Couldn't connect to server|Connection timed out|unable to access '?https?:|Operation timed out|Network is unreachable|SSL certificate problem|schannel/i, () => '连不上远端服务器：请检查网络、代理或证书设置后重试'),
    rule(/Please tell me who you are|unable to auto-detect email address|empty ident name|Author identity unknown/i, () => '还没有配置提交者身份：请在终端执行 git config --global user.name "名字" 和 git config --global user.email "邮箱"'),
    rule(/would be overwritten by (merge|checkout|switch)|Your local changes to the following files would be overwritten|untracked working tree files would be overwritten|Please commit your changes or stash them/i, () => '本地有未提交的改动会被这次操作覆盖，请先提交、暂存或放弃这些改动再试'),
    rule(/You have not concluded your merge|MERGE_HEAD exists|you need to resolve your current index first|Exiting because of an unresolved conflict/i, () => '上一次合并或冲突还没有收尾，请先完成或放弃当前合并'),
    rule(/not a git repository/i, () => '当前文件夹不是 Git 仓库'),
    rule(/already exists/i, () => '同名分支已经存在，请换一个名称'),
    rule(/index\.lock|Another git process seems to be running/i, () => '另一个 Git 操作正在占用仓库（index.lock），请稍等片刻或关闭其他 Git 工具后重试'),
    rule(/did not match any file|pathspec .* did not match/i, () => '找不到对应的文件或路径'),
    rule(/does not have any commits yet|bad default revision|ambiguous argument 'HEAD'|unknown revision or path not in the working tree/i, () => '仓库里还没有可用的提交'),
    rule(/refusing to merge unrelated histories/i, () => '两个分支没有共同的历史，无法直接合并'),
    rule(/divergent branches|not possible to fast-forward|Need to specify how to reconcile divergent branches/i, () => '本地与远端分支已经分叉：请先拉取合并；可在终端执行 git config pull.rebase false 固定为合并方式'),
    rule(/not something we can merge|does not point to a commit/i, () => '这个分支没有可以合并的提交'),
    rule(/is a directory|No such file or directory|ENOENT/i, () => '找不到对应的文件或文件夹'),
    rule(/CONFLICT \(|Automatic merge failed|fix conflicts and then commit/i, () => '操作产生了冲突，解决冲突后才能继续')
  ]
  for (const h of hits) if (h) return h
  return raw
}