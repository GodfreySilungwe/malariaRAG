export default function registerServiceWorker(onUpdate) {
  if (process.env.NODE_ENV !== 'production' || !('serviceWorker' in navigator)) {
    return () => {};
  }

  let registration;
  let updateInterval;

  const notifyIfWaiting = () => {
    if (registration?.waiting && navigator.serviceWorker.controller) {
      onUpdate(registration);
    }
  };

  const updateWhenVisible = () => {
    if (document.visibilityState === 'visible' && registration) {
      registration.update().catch(() => {});
    }
  };

  navigator.serviceWorker.register('/service-worker.js')
    .then((serviceWorkerRegistration) => {
      registration = serviceWorkerRegistration;
      notifyIfWaiting();

      registration.addEventListener('updatefound', () => {
        const installingWorker = registration.installing;
        if (!installingWorker) return;

        installingWorker.addEventListener('statechange', () => {
          if (installingWorker.state === 'installed') notifyIfWaiting();
        });
      });

      updateInterval = window.setInterval(updateWhenVisible, 5 * 60 * 1000);
      document.addEventListener('visibilitychange', updateWhenVisible);
    })
    .catch((error) => {
      console.error('Application offline support could not be enabled.', error);
    });

  return () => {
    if (updateInterval) window.clearInterval(updateInterval);
    document.removeEventListener('visibilitychange', updateWhenVisible);
  };
}
