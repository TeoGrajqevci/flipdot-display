// Calls to the display server. The admin password, once entered, is kept for this tab.
const PASSWORD_KEY = 'flipdot-admin-password'

export function adminPassword() {
  try { return sessionStorage.getItem(PASSWORD_KEY) ?? '' } catch { return '' }
}

export function rememberAdminPassword(password) {
  try { sessionStorage.setItem(PASSWORD_KEY, password) } catch { /* Storage may be unavailable. */ }
}

// The id the display server gave this page: it shows that requests come from the
// page that has taken control of the display.
let clientId = ''
export function setClientId(id) {
  clientId = String(id ?? '')
}

function headers(extra = {}) {
  const password = adminPassword()
  const result = clientId ? { ...extra, 'X-Flipdot-Client': clientId } : { ...extra }
  if (password) result['X-Flipdot-Admin'] = password
  return result
}

async function result(response) {
  let body
  try { body = await response.json() } catch { body = {} }
  if (!response.ok) {
    throw Object.assign(new Error(body.error || `The display computer answered ${response.status}.`), { status: response.status })
  }
  return body
}

export async function api(path, { method = 'POST', body } = {}) {
  const response = await fetch(path, {
    method,
    headers: headers(body === undefined ? {} : { 'Content-Type': 'application/json' }),
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  return result(response)
}

// Uploads with progress (fetch cannot report it), resolves with the server's answer.
// `signal` cancels it.
export function uploadFile(file, { onProgress, signal } = {}) {
  return new Promise((resolve, reject) => {
    const request = new XMLHttpRequest()
    signal?.addEventListener('abort', () => request.abort(), { once: true })
    request.open('POST', `/api/upload?filename=${encodeURIComponent(file.name)}`)
    request.setRequestHeader('Content-Type', 'application/octet-stream')
    for (const [name, value] of Object.entries(headers())) request.setRequestHeader(name, value)
    request.upload.addEventListener('progress', (event) => {
      if (event.lengthComputable) onProgress?.(event.loaded / event.total)
    })
    request.addEventListener('load', () => {
      let body
      try { body = JSON.parse(request.responseText) } catch { body = {} }
      if (request.status >= 200 && request.status < 300) resolve(body)
      else reject(new Error(body.error || `The display computer answered ${request.status}.`))
    })
    request.addEventListener('error', () => reject(new Error('The upload failed. Check the Wi-Fi and try again.')))
    request.addEventListener('abort', () => reject(new Error('The upload was cancelled.')))
    request.send(file)
  })
}
