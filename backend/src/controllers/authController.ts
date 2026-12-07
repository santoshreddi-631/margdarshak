import { Request, Response, NextFunction } from 'express';
import { AuthenticatedRequest } from '../types';
import { authService } from '../services/authService';
import { sendSuccess } from '../utils/response';
import { UnauthorizedError } from '../utils/appError';

export class AuthController {
  async register(req: Request, res: Response, next: NextFunction) {
    try {
      const result = await authService.register(req.body || {});
      return sendSuccess(res, result, 'Account registered successfully', 201);
    } catch (err) {
      next(err);
    }
  }

  async login(req: Request, res: Response, next: NextFunction) {
    try {
      const result = await authService.login(req.body || {});
      return sendSuccess(res, result, 'Signed in successfully');
    } catch (err) {
      next(err);
    }
  }

  async me(req: AuthenticatedRequest, res: Response, next: NextFunction) {
    try {
      if (!req.user?.id) throw new UnauthorizedError();
      const result = await authService.getCurrentUser(
        req.user.id,
        req.user.email,
        req.user.role,
        req.token
      );
      return sendSuccess(res, result, 'Authenticated user retrieved');
    } catch (err) {
      next(err);
    }
  }
}

export const authController = new AuthController();
