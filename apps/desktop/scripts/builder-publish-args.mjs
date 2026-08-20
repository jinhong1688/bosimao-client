export function builderPublishArgs(publishUrl, channel = 'rc') {
  const raw = String(publishUrl || '').trim()
  if (!raw) return []
  const parsed = new URL(raw)
  if (parsed.protocol !== 'https:') throw new Error('BOSIMAO_APP_UPDATE_URL must be HTTPS')
  const releaseChannel = String(channel || '').trim()
  if (!/^[a-z0-9][a-z0-9._-]*$/i.test(releaseChannel)) {
    throw new Error('BOSIMAO_APP_UPDATE_CHANNEL is invalid')
  }
  return []
}
