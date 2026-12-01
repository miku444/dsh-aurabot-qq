// 她在每个群里的身份（群主 / 管理员 / 普通成员）：决定能不能做群管。查一次缓存 10 分钟。
//
// 速度注意（2026-11-30）：这里以前每次都带 no_cache:true 去问网关，SnowLuma 那条路要重新拉群成员列表，
// 实测 330~460ms；网关一抖动就直接吃满 8s 超时，而且失败不缓存 —— 每一轮都要再等一次。
// 现在：① 走网关自己的缓存（no_cache 不传，实测 3~15ms）；② 超时压到 3s；③ 不重试；
// ④ 失败也记 60 秒，抖动期间不再反复卡；⑤ 已经有旧值时永远先返回旧值。

const TTL = 10 * 60_000
const ERR_TTL = 60_000
const TIMEOUT_MS = 3000
export const ROLE_LABEL = { owner: '群主', admin: '管理员', member: '普通成员' }

export function createGroupRoles({ onebot, getConfig, log }) {
  const cache = new Map() // groupId → { role, at }
  const inflight = new Map()

  async function fetchRole(gid) {
    const c = cache.get(String(gid))
    const r = await onebot.call('get_group_member_info', { group_id: Number(gid), user_id: Number(getConfig().botQQ) }, { timeoutMs: TIMEOUT_MS, retries: 0 })
    const role = ['owner', 'admin', 'member'].includes(r && r.role) ? r.role : 'member'
    cache.set(String(gid), { role, at: Date.now() })
    return role
  }

  /** 查身份（会等结果）。查不到返回 ''。 */
  async function get(gid, { fresh = false } = {}) {
    const c = cache.get(String(gid))
    if (!fresh && c && Date.now() - c.at < TTL) return c.role
    if (!inflight.has(String(gid))) {
      inflight.set(String(gid), fetchRole(gid).catch((error) => {
        log?.debug(`查群 ${gid} 里的身份失败：`, error.message)
        // 失败也记一笔（短 TTL）：网关抖动时别每一轮都再等一次超时
        if (c) cache.set(String(gid), { role: c.role, at: Date.now() - TTL + ERR_TTL })
        else cache.set(String(gid), { role: '', at: Date.now() - TTL + ERR_TTL })
        return c ? c.role : ''
      }).finally(() => inflight.delete(String(gid))))
    }
    return inflight.get(String(gid))
  }

  /** 同步拿缓存（给每轮上下文用），过期就顺手在后台刷新。 */
  function peek(gid) {
    const c = cache.get(String(gid))
    if (!c || Date.now() - c.at >= TTL) get(gid).catch(() => {})
    return c ? c.role : ''
  }

  const canManage = (role) => role === 'owner' || role === 'admin'

  return { get, peek, canManage, label: (role) => ROLE_LABEL[role] || '不清楚' }
}
