import {
  Injectable,
  NotFoundException,
  ForbiddenException,
  ConflictException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { StorageService } from '../storage/storage.service';
import { MakeScholarDto } from './users.dto';

const USER_FIELDS = {
  id: true,
  name: true,
  email: true,
  role: true,
  approved: true,
  createdAt: true,
  scholarProfile: { select: { id: true, name: true, claimStatus: true } },
} as const;

@Injectable()
export class UsersService {
  constructor(private prisma: PrismaService, private storage: StorageService) {}

  async findAll() {
    return this.prisma.user.findMany({
      select: USER_FIELDS,
      orderBy: { createdAt: 'desc' },
    });
  }

  // Promote a normal user to scholar. Three cases:
  //  - scholarId given: link that existing, unclaimed profile (e.g. a historical scholar with books)
  //  - user already applied: approve their application profile (name/biography may be overridden)
  //  - otherwise: create a new approved profile, named after the user unless a name is given
  // Books they upload still go through DRAFT → PENDING → admin approval.
  async makeScholar(userId: string, dto: MakeScholarDto) {
    const user = await this.prisma.user.findUnique({
      where: { id: userId }, include: { scholarProfile: true },
    });
    if (!user) throw new NotFoundException('User not found');
    if (user.role === 'ADMIN' || user.role === 'SUPER_ADMIN') {
      throw new ForbiddenException('Admins cannot be made scholars');
    }

    const own = user.scholarProfile;
    if (user.role === 'SCHOLAR' && own?.claimStatus === 'APPROVED') {
      throw new ConflictException('User is already a scholar; revoke first to link a different profile');
    }

    const ops: Prisma.PrismaPromise<unknown>[] = [];
    let discardedPicture: string | null = null;

    if (dto.scholarId && dto.scholarId !== own?.id) {
      const target = await this.prisma.scholar.findUnique({ where: { id: dto.scholarId } });
      if (!target)       throw new NotFoundException('Scholar profile not found');
      if (target.userId) throw new ConflictException('That scholar profile is already linked to another account');
      if (own) {
        // Their own application is replaced by the linked profile. Unapproved
        // scholars cannot upload, so it should hold no books; refuse if it does.
        const books = await this.prisma.book.count({ where: { scholarId: own.id } });
        if (books) throw new ConflictException('This user\'s own scholar profile has books; revoke and resolve those first');
        ops.push(this.prisma.scholar.delete({ where: { id: own.id } }));
        discardedPicture = own.pictureUrl;
      }
      ops.push(this.prisma.scholar.update({
        where: { id: target.id },
        data:  { userId, claimStatus: 'APPROVED', reviewNote: null },
      }));
    } else if (own) {
      ops.push(this.prisma.scholar.update({
        where: { id: own.id },
        data: {
          claimStatus: 'APPROVED',
          reviewNote:  null,
          ...(dto.name && { name: dto.name }),
          ...(dto.biography !== undefined && { biography: dto.biography || null }),
        },
      }));
    } else {
      ops.push(this.prisma.scholar.create({
        data: {
          userId,
          name:        dto.name || user.name,
          biography:   dto.biography || null,
          claimStatus: 'APPROVED',
        },
      }));
    }

    ops.push(this.prisma.user.update({ where: { id: userId }, data: { role: 'SCHOLAR' } }));
    await this.prisma.$transaction(ops);
    if (discardedPicture) this.storage.deleteFile(discardedPicture).catch(() => {});

    return this.prisma.user.findUnique({ where: { id: userId }, select: USER_FIELDS });
  }

  // Back to a normal user. The scholar profile and its books stay in the
  // library, just without a linked account.
  async revokeScholar(userId: string) {
    const user = await this.prisma.user.findUnique({ where: { id: userId } });
    if (!user) throw new NotFoundException('User not found');
    if (user.role !== 'SCHOLAR') throw new ConflictException('User is not a scholar');

    await this.prisma.$transaction([
      this.prisma.scholar.updateMany({
        where: { userId },
        data:  { userId: null, claimStatus: null, reviewNote: null },
      }),
      this.prisma.user.update({ where: { id: userId }, data: { role: 'USER' } }),
    ]);
    return this.prisma.user.findUnique({ where: { id: userId }, select: USER_FIELDS });
  }

  async findPendingAdmins() {
    return this.prisma.user.findMany({
      where: { role: 'ADMIN', approved: false },
      select: {
        id: true,
        name: true,
        email: true,
        role: true,
        approved: true,
        createdAt: true,
      },
    });
  }

  async approveAdmin(userId: string) {
    const user = await this.prisma.user.findUnique({ where: { id: userId } });
    if (!user) throw new NotFoundException('User not found');
    if (user.role !== 'ADMIN') throw new ForbiddenException('User is not an admin');

    return this.prisma.user.update({
      where: { id: userId },
      data: { approved: true },
      select: { id: true, name: true, email: true, role: true, approved: true },
    });
  }

  async promoteToAdmin(userId: string) {
    const user = await this.prisma.user.findUnique({ where: { id: userId } });
    if (!user) throw new NotFoundException('User not found');
    if (user.role === 'SUPER_ADMIN') throw new ForbiddenException('Cannot change the super admin role');
    if (user.role === 'ADMIN')       throw new ConflictException('User is already an admin');

    return this.prisma.user.update({
      where: { id: userId },
      data: { role: 'ADMIN', approved: false },
      select: { id: true, name: true, email: true, role: true, approved: true },
    });
  }

  async deleteUser(userId: string) {
    const user = await this.prisma.user.findUnique({ where: { id: userId } });
    if (!user) throw new NotFoundException('User not found');
    if (user.role === 'SUPER_ADMIN') throw new ForbiddenException('Cannot delete super admin');

    try {
      await this.prisma.user.delete({ where: { id: userId } });
    } catch (e) {
      // P2003 = FK violation (user still owns books / events)
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2003') {
        throw new ConflictException('User has books or events; reassign or delete them first');
      }
      throw e;
    }
    return { message: 'User deleted' };
  }
}
