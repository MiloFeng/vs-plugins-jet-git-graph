import { randomUUID } from 'node:crypto'

// Only the public service has this contract. Never derive an API endpoint
// (or a destination for the VS Code session token) from repository config.
export function githubRepository(url: string) {
  const match =
    /^(?:https:\/\/github\.com(?::443)?\/|ssh:\/\/git@github\.com(?::22)?\/|git@github\.com:)([a-z0-9-]+)\/([a-z0-9_.-]+?)(?:\.git)?\/?$/i.exec(
      url,
    )
  if (!match || match[2] === '.' || match[2] === '..') return
  return { owner: match[1], name: match[2] }
}

const lookup = `query BranchForDeletion($owner: String!, $name: String!, $ref: String!) {
  viewer { id login }
  repository(owner: $owner, name: $name) {
    id nameWithOwner
    defaultBranchRef { name }
    ref(qualifiedName: $ref) {
      id prefix name target { __typename oid }
      refUpdateRule { allowsDeletions }
    }
  }
}`
const remove = `mutation DeleteBranch($input: UpdateRefsInput!) {
  updateRefs(input: $input) { clientMutationId }
}`

type Lookup = {
  viewer: { id: string; login: string }
  repository: {
    id: string
    nameWithOwner: string
    defaultBranchRef?: { name: string }
    ref?: {
      id: string
      prefix: string
      name: string
      target?: { __typename: string; oid: string }
      refUpdateRule?: { allowsDeletions: boolean }
    }
  }
}

export async function githubDeletion(
  repo: { owner: string; name: string },
  source: string,
  oid: string,
  session: (() => Promise<string>) | undefined,
  signal: AbortSignal,
) {
  if (!source.startsWith('refs/heads/') || source === 'refs/heads/master' || !/^[0-9a-f]{40}$/.test(oid))
    throw Error('不支持删除该 GitHub 分支')
  const token = await session?.()
  if (!token) throw Error('请先在 VS Code 中授权 GitHub 账户访问此仓库')
  async function request<T>(query: string, variables: object): Promise<T> {
    const failure =
      query === remove
        ? 'GitHub 未确认删除，目标可能已变化或受保护。请 Fetch 核对后再操作。'
        : '无法核对 GitHub 仓库或分支，请检查网络和账户权限。'
    try {
      const response = await fetch('https://api.github.com/graphql', {
        method: 'POST',
        redirect: 'error',
        signal: AbortSignal.any([signal, AbortSignal.timeout(30000)]),
        headers: {
          Authorization: 'Bearer ' + token,
          'Content-Type': 'application/json',
          'User-Agent': 'JetGit-Graph',
        },
        body: JSON.stringify({ query, variables }),
      })
      if (!response.ok) throw Error()
      const result = (await response.json()) as { data?: T; errors?: unknown[] }
      if (result.errors?.length || !result.data) throw Error()
      return result.data
    } catch {
      // Do not relay request headers, server text or token-bearing exceptions.
      throw Error(failure)
    }
  }
  const { viewer, repository } = await request<Lookup>(lookup, { ...repo, ref: source })
  const branch = repository?.ref
  if (
    !viewer?.id ||
    !viewer.login ||
    !repository?.id ||
    repository.nameWithOwner?.toLowerCase() !== (repo.owner + '/' + repo.name).toLowerCase() ||
    !branch?.id ||
    branch.prefix !== 'refs/heads/' ||
    branch.prefix + branch.name !== source ||
    branch.target?.__typename !== 'Commit' ||
    branch.target.oid !== oid
  )
    throw Error('GitHub 仓库、直接分支或提交与预览不一致，请 Fetch 后核对')
  if (
    !repository.defaultBranchRef?.name ||
    repository.defaultBranchRef.name === branch.name ||
    branch.refUpdateRule?.allowsDeletions === false
  )
    throw Error('GitHub 默认分支或受保护分支不能删除')

  return {
    identity: [repository.id, branch.id, viewer.id],
    label: 'github.com/' + repository.nameWithOwner + ' · ' + viewer.login,
    async execute() {
      const clientMutationId = randomUUID()
      const result = await request<{ updateRefs?: { clientMutationId: string } }>(remove, {
        input: {
          clientMutationId,
          repositoryId: repository.id,
          refUpdates: [{ name: source, beforeOid: oid, afterOid: '0'.repeat(40), force: false }],
        },
      })
      if (result.updateRefs?.clientMutationId !== clientMutationId)
        throw Error('GitHub 未返回匹配的删除回执，请 Fetch 核对分支')
    },
  }
}
