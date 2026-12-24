import NextAuth from 'next-auth';
import Credentials from 'next-auth/providers/credentials';
import { prisma } from '@/lib/prisma';
import bcrypt from 'bcryptjs';

import { parsePermissions } from '@/lib/permissions';
import { getEnvSecret } from '@/lib/secret-utils';

interface CachedSessionUser {
  role: 'SUPER_ADMIN' | 'HR_ADMIN' | 'ACCOUNTANT' | 'EMPLOYEE';
  status: string;
  permissions: string[];
  expiresAt: number;
}

const SESSION_USER_CACHE_TTL_MS = 10_000;
const MAX_SESSION_CACHE_SIZE = 200;
const sessionUserCache = new Map<string, CachedSessionUser>();

export function invalidateUserSessionCache(userId?: string): void {
  if (userId) {
    sessionUserCache.delete(userId);
  } else {
    sessionUserCache.clear();
  }
}

declare module 'next-auth' {
  interface Session {
    user: {
      id: string;
      email: string;
      name: string;
      role: 'SUPER_ADMIN' | 'HR_ADMIN' | 'ACCOUNTANT' | 'EMPLOYEE';
      permissions?: string[];
    };
  }

  interface User {
    role: 'SUPER_ADMIN' | 'HR_ADMIN' | 'ACCOUNTANT' | 'EMPLOYEE';
    permissions?: string[];
  }
}

export const { handlers, auth, signIn, signOut } = NextAuth({
  providers: [
    Credentials({
      name: 'credentials',
      credentials: {
        email: { label: 'Email', type: 'email' },
        password: { label: 'Password', type: 'password' },
      },
      async authorize(credentials) {
        if (!credentials?.email || !credentials?.password) {
          return null;
        }

        try {
          const user = await prisma.user.findUnique({
            where: { email: credentials.email as string },
          });

          if (!user || user.status !== 'ACTIVE') {
            return null;
          }

          const isValid = await bcrypt.compare(
            credentials.password as string,
            user.password
          );

          if (!isValid) {
            return null;
          }

              let rawPermissions = (user as any).permissions;
              if (rawPermissions === undefined) {
                try {
                  const rawRows: any[] = await prisma.$queryRaw`SELECT permissions FROM users WHERE id = ${user.id} LIMIT 1`;
                  rawPermissions = rawRows[0]?.permissions;
                } catch (e) {
                  console.warn('Could not query raw permissions in authorize:', e);
                }
              }

            const permissions = parsePermissions(rawPermissions, user.role);

            return {
              id: user.id,
              email: user.email,
              name: user.name,
              role: user.role as any,
              permissions,
            };
          } catch (error) {
            console.error('Authorize error in NextAuth:', error);
            return null;
          }
        },
    }),
  ],
  session: {
    strategy: 'jwt',
    maxAge: 24 * 60 * 60, // 24 hours
  },
  callbacks: {
    async jwt({ token, user, trigger, session }) {
      if (user) {
        token.id = user.id as string;
        token.role = user.role;
        (token as any).permissions = user.permissions || [];
      }
      if (trigger === 'update' && session?.user) {
        if (session.user.role) token.role = session.user.role;
        if (session.user.permissions) (token as any).permissions = session.user.permissions;
      }
      return token;
    },
    async session({ session, token }) {
      if (session.user) {
        session.user.id = token.id as string;

        // In Edge runtime (e.g. Next.js middleware), Prisma Client cannot run.
        // Return token directly so middleware is instantaneous and never throws Edge errors.
        const isEdge =
          process.env.NEXT_RUNTIME === 'edge' ||
          typeof (globalThis as any).EdgeRuntime !== 'undefined';

        if (isEdge) {
          session.user.role = token.role as 'SUPER_ADMIN' | 'HR_ADMIN' | 'ACCOUNTANT' | 'EMPLOYEE';
          session.user.permissions = ((token as any).permissions as string[]) || [];
          return session;
        }

        // In Node.js runtime (layouts, pages, server actions, route handlers):
        // Use a short 10s TTL cache (immediately invalidated on user updates/blocks)
        // so pages avoid repeated auth SQL roundtrips while keeping changes instant.
        const userId = String(token.id || '');
        const now = Date.now();
        const cached = userId ? sessionUserCache.get(userId) : undefined;
        if (cached && cached.expiresAt > now) {
          if (cached.status === 'INACTIVE') {
            session.user.role = 'EMPLOYEE' as any;
            session.user.permissions = [];
          } else {
            session.user.role = cached.role;
            session.user.permissions = cached.permissions;
          }
          return session;
        }

        try {
          const freshRows: any[] = await prisma.$queryRaw`
            SELECT role, status, permissions FROM users WHERE id = ${token.id} LIMIT 1
          `;
          const freshUser = freshRows[0];

          if (freshUser) {
            const parsedPerms = parsePermissions(freshUser.permissions, freshUser.role);
            if (userId) {
              if (sessionUserCache.size >= MAX_SESSION_CACHE_SIZE) {
                for (const [k, v] of sessionUserCache.entries()) {
                  if (v.expiresAt <= now) sessionUserCache.delete(k);
                }
                if (sessionUserCache.size >= MAX_SESSION_CACHE_SIZE) {
                  sessionUserCache.clear();
                }
              }
              sessionUserCache.set(userId, {
                role: freshUser.role as 'SUPER_ADMIN' | 'HR_ADMIN' | 'ACCOUNTANT' | 'EMPLOYEE',
                status: String(freshUser.status || 'ACTIVE'),
                permissions: parsedPerms,
                expiresAt: now + SESSION_USER_CACHE_TTL_MS,
              });
            }

            // Block inactive users in real-time
            if (freshUser.status === 'INACTIVE') {
              session.user.role = 'EMPLOYEE' as any;
              session.user.permissions = [];
              return session;
            }

            session.user.role = freshUser.role as 'SUPER_ADMIN' | 'HR_ADMIN' | 'ACCOUNTANT' | 'EMPLOYEE';
            session.user.permissions = parsedPerms;
          } else {
            // User deleted — fall back to stale token
            session.user.role = token.role as 'SUPER_ADMIN' | 'HR_ADMIN' | 'ACCOUNTANT' | 'EMPLOYEE';
            session.user.permissions = ((token as any).permissions as string[]) || [];
          }
        } catch {
          // DB unreachable — fall back to stale JWT values quietly
          session.user.role = token.role as 'SUPER_ADMIN' | 'HR_ADMIN' | 'ACCOUNTANT' | 'EMPLOYEE';
          session.user.permissions = ((token as any).permissions as string[]) || [];
        }
      }
      return session;
    },
  },
  pages: {
    signIn: '/login',
  },
  secret: getEnvSecret(['AUTH_SECRET', 'NEXTAUTH_SECRET'], 'nextauth-secret'),
  trustHost: true,
});
