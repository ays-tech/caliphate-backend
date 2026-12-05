import { Injectable } from '@nestjs/common';
import { AuthGuard } from '@nestjs/passport';

// Attaches req.user when a valid token is present; anonymous otherwise.
@Injectable()
export class OptionalJwtAuthGuard extends AuthGuard('jwt') {
  handleRequest(_err: any, user: any) {
    return user || null;
  }
}
