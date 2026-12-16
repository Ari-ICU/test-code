import { Body, Controller, Get, HttpCode, Post, Req, Res, UnauthorizedException } from '@nestjs/common';
import {
  createSignedSessionValue,
  getStudioAuthToken,
  isLocalAuthBypassAllowed,
  isRequestAuthenticated,
  isSecureRequest,
  parseCookies,
  revokeSessionValue,
  SESSION_COOKIE_NAME,
  timingSafeEqualStr
} from './security.config';

@Controller('api')
export class AuthController {
  @Get('health')
  health() {
    return { ok: true, service: 'donghua-translation-studio' };
  }

  @Get('auth/status')
  authStatus(@Req() req: any) {
    const authenticated = isRequestAuthenticated(req);
    const localBypass = isLocalAuthBypassAllowed(req);
    return {
      authenticated,
      authRequired: !localBypass,
      mode: localBypass ? 'local' : 'token'
    };
  }

  @Post('auth/login')
  @HttpCode(200)
  login(@Body() body: { token?: string }, @Req() req: any, @Res({ passthrough: true }) res: any) {
    const presented = String(body?.token || '').trim();
    const expected = getStudioAuthToken();
    if (!presented || !timingSafeEqualStr(presented, expected)) {
      throw new UnauthorizedException('Invalid studio access token');
    }

    const sessionVal = createSignedSessionValue();
    const isSecure = isSecureRequest(req);

    const cookieParts = [
      `${SESSION_COOKIE_NAME}=${encodeURIComponent(sessionVal)}`,
      'Path=/',
      'HttpOnly',
      'SameSite=Lax',
      `Max-Age=${7 * 24 * 60 * 60}`
    ];
    if (isSecure) {
      cookieParts.push('Secure');
    }
    res.setHeader('Set-Cookie', cookieParts.join('; '));
    return { ok: true, authenticated: true };
  }

  @Post('auth/logout')
  @HttpCode(200)
  logout(@Req() req: any, @Res({ passthrough: true }) res: any) {
    const cookies = parseCookies(req?.headers?.cookie);
    const currentCookie = cookies[SESSION_COOKIE_NAME];
    if (currentCookie) {
      revokeSessionValue(currentCookie);
    }

    const isSecure = isSecureRequest(req);
    const cookieParts = [
      `${SESSION_COOKIE_NAME}=`,
      'Path=/',
      'HttpOnly',
      'SameSite=Lax',
      'Max-Age=0'
    ];
    if (isSecure) {
      cookieParts.push('Secure');
    }
    res.setHeader('Set-Cookie', cookieParts.join('; '));
    return { ok: true, authenticated: false };
  }
}
