const { app } = require('electron');
const { X509Certificate } = require('node:crypto');
const { origin, pin } = require('./account-home.json');

app.on('certificate-error', (event, webContents, url, error, certificate, callback) => {
  let matches = false;
  try {
    matches = new URL(url).origin === origin &&
      new X509Certificate(certificate.data).fingerprint256.replaceAll(':', '') === pin;
  } catch {}
  if (matches) event.preventDefault();
  callback(matches);
});
