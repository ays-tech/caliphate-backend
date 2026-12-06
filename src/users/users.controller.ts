import {
  Controller,
  Get,
  Patch,
  Delete,
  Param,
  Body,
  UseGuards,
  ParseUUIDPipe,
} from '@nestjs/common';
import { UsersService } from './users.service';
import { MakeScholarDto } from './users.dto';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { RolesGuard } from '../common/guards/roles.guard';
import { Roles } from '../common/decorators/roles.decorator';
import { Role } from '../common/enums/role.enum';

@Controller('users')
@UseGuards(JwtAuthGuard, RolesGuard)
export class UsersController {
  constructor(private usersService: UsersService) {}

  @Get()
  @Roles(Role.ADMIN, Role.SUPER_ADMIN)
  findAll() {
    return this.usersService.findAll();
  }

  // Scholar promotion: any admin (books they upload still need approval)
  @Patch(':id/make-scholar')
  @Roles(Role.ADMIN, Role.SUPER_ADMIN)
  makeScholar(@Param('id', ParseUUIDPipe) id: string, @Body() dto: MakeScholarDto) {
    return this.usersService.makeScholar(id, dto);
  }

  @Patch(':id/revoke-scholar')
  @Roles(Role.ADMIN, Role.SUPER_ADMIN)
  revokeScholar(@Param('id', ParseUUIDPipe) id: string) {
    return this.usersService.revokeScholar(id);
  }

  @Get('pending-admins')
  @Roles(Role.SUPER_ADMIN)
  findPendingAdmins() {
    return this.usersService.findPendingAdmins();
  }

  @Patch(':id/approve')
  @Roles(Role.SUPER_ADMIN)
  approveAdmin(@Param('id', ParseUUIDPipe) id: string) {
    return this.usersService.approveAdmin(id);
  }

  @Patch(':id/promote')
  @Roles(Role.SUPER_ADMIN)
  promoteToAdmin(@Param('id', ParseUUIDPipe) id: string) {
    return this.usersService.promoteToAdmin(id);
  }

  @Delete(':id')
  @Roles(Role.SUPER_ADMIN)
  deleteUser(@Param('id', ParseUUIDPipe) id: string) {
    return this.usersService.deleteUser(id);
  }
}
