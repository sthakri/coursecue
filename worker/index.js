self.addEventListener('push', function(event) {
  let data = {}
  try {
    data = event.data?.json() ?? {}
  } catch {
    // Non-JSON or empty payload — fall back to default text instead of crashing
  }
  event.waitUntil(
    self.registration.showNotification(typeof data.title === 'string' && data.title ? data.title : 'CourseCue', {
      body: typeof data.body === 'string' && data.body ? data.body : 'Open CourseCue to see your planner.',
      icon: '/icons/icon-192.png',
      ...(data.silent === true ? { silent: true } : {}),
      data: {
        assignmentId: data.assignmentId,
        ...(data.destination === 'canvas-reconnect' ? { destination: data.destination } : {}),
      },
    })
  )
})

// Older releases cached the authenticated start page through next-pwa's
// default runtime route. New releases cache static assets only.
self.addEventListener('activate', function(event) {
  event.waitUntil(caches.delete('start-url'))
})

// Build destinations from known routes rather than using URLs from the payload.
// https://developer.mozilla.org/en-US/docs/Web/API/ServiceWorkerGlobalScope/notificationclick_event
self.addEventListener('notificationclick', function(event) {
  event.notification.close()
  const { assignmentId, destination } = event.notification.data ?? {}
  const hasAssignment = typeof assignmentId === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(assignmentId)
  const reconnectsCanvas = destination === 'canvas-reconnect'
  const path = reconnectsCanvas ? '/onboarding' : hasAssignment ? '/dashboard/assignments?assignment=' + assignmentId : '/dashboard'
  const target = new URL(path, self.location.origin).href
  event.waitUntil((async () => {
    const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true })
    for (const client of windows) {
      const url = new URL(client.url)
      if (url.origin !== self.location.origin) continue
      const isDashboard = url.pathname === '/dashboard' || url.pathname.startsWith('/dashboard/')
      if (url.href === target || (!reconnectsCanvas && !hasAssignment && isDashboard)) return client.focus()
      const navigated = await client.navigate(target).catch(() => null)
      if (navigated) return navigated.focus()
    }
    return self.clients.openWindow(target)
  })())
})
