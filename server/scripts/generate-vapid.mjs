import webpush from 'web-push';

const keys = webpush.generateVAPIDKeys();
console.log('Добавьте в .env на сервере (Coolify → приложение → Environment Variables):\n');
console.log(`VAPID_PUBLIC_KEY=${keys.publicKey}`);
console.log(`VAPID_PRIVATE_KEY=${keys.privateKey}`);
console.log('VAPID_SUBJECT=mailto:admin@your-domain.com');
