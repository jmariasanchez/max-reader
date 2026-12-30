// Keep the reload link usable even if a module fails before the app runs.
try {
  await import('./app.js')
} catch (error) {
  document.getElementById('startupStatus').textContent = 'Could not start the reader. Check your connection and reload.'
  console.error(error)
}
