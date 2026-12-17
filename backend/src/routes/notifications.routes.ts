import { Router } from 'express';
import * as ctrl from '../controllers/notifications.controller';
import { authenticate, optionalAuthenticate } from '../middleware/auth';

const router = Router();

// Push (Expo): van antes de '/:id' para que DELETE /push-token no lo capture esa ruta.
router.post('/push-token', optionalAuthenticate, ctrl.registerPushToken);
router.delete('/push-token', ctrl.removePushToken);

router.get('/', authenticate, ctrl.getNotifications);
router.patch('/:id/read', authenticate, ctrl.markAsRead);
router.patch('/read-all', authenticate, ctrl.markAllAsRead);
router.delete('/:id', authenticate, ctrl.deleteNotification);
router.post('/preferences', authenticate, ctrl.updatePreferences);

export default router;
