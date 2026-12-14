import type { Metadata } from "next";
import "./globals.css";
import { AppShell } from "@/components/app-shell";
import { ThemeProvider } from "@/components/theme-provider";
import { getDb } from "@/server/db/client";
import { companies } from "@/server/db/schema";
import { and, eq, inArray, sql } from "drizzle-orm";
import { POST_APPROVAL } from "@/server/domain/lifecycle";
import { getActiveContext, type MarketView, type TenantWorkspace } from "@/server/repo/markets";
import { getActiveTeamMember } from "@/server/repo/team";
import { sanitizeMemberForClient } from "@/server/auth-guards";
import type { TeamMember } from "@/server/domain/team";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Astraventa Lead Intelligence & Qualification Engine",
  description: "Multi-Tenant & Multi-Niche Outbound Sales Intelligence & Qualification Platform",
  icons: {
    icon: "/logo.png",
    shortcut: "/logo.png",
    apple: "/logo.png",
  },
};

export default async function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  let reviewCount = 0;
  let approvedCount = 0;
  let callerCount = 0;
  let activeTenant: TenantWorkspace | undefined;
  let allTenants: TenantWorkspace[] = [];
  let activeMarket: MarketView | undefined;
  let tenantMarkets: MarketView[] = [];
  let allMarkets: MarketView[] = [];
  let activeMember: TeamMember | undefined;
  let allMembers: TeamMember[] = [];

  try {
    const db = await getDb();
    const teamCtx = await getActiveTeamMember(db);

    if (!teamCtx.activeMember || teamCtx.activeMember.id === "guest") {
      // Unauthenticated visitors (/login, /invite) must not receive workspace topology or member lists
      activeMember = teamCtx.activeMember;
    } else {
      const ctx = await getActiveContext(db);
      activeTenant = ctx.tenant;
      allTenants = ctx.allTenants;
      activeMarket = ctx.market;
      tenantMarkets = ctx.tenantMarkets;
      allMarkets = ctx.allMarkets;

      const isOwnerOrManager =
        teamCtx.activeMember.role === "OWNER" ||
        Boolean(teamCtx.activeMember.permissions.manageTeamAndSettings);

      activeMember = sanitizeMemberForClient(teamCtx.activeMember, {
        includeInviteToken: false,
      });
      allMembers = teamCtx.allMembers.map((m) =>
        sanitizeMemberForClient(m, {
          includeInviteToken: false,
          includeEmail: isOwnerOrManager || m.id === teamCtx.activeMember.id,
        })
      );

      reviewCount = ctx.market.reviewCount || 0;
      approvedCount = ctx.market.approvedCount || 0;

      if (isOwnerOrManager) {
        const [row] = await db
          .select({ n: sql<number>`count(*)::int` })
          .from(companies)
          .where(inArray(companies.status, [...POST_APPROVAL]));
        callerCount = Number(row?.n ?? 0);
      } else {
        const [row] = await db
          .select({ n: sql<number>`count(*)::int` })
          .from(companies)
          .where(
            and(
              eq(companies.assignedMemberId, teamCtx.activeMember.id),
              inArray(companies.status, [...POST_APPROVAL])
            )
          );
        callerCount = Number(row?.n ?? 0);
      }
    }
  } catch {
    // Safe fallback if DB is initializing
  }

  return (
    <html lang="en" suppressHydrationWarning>
      <head>
        <script
          dangerouslySetInnerHTML={{
            __html: `(function(){try{var t=localStorage.getItem('astraventa_theme');if(t==='light'||t==='dark'){document.documentElement.setAttribute('data-theme',t);}else{document.documentElement.setAttribute('data-theme','dark');}}catch(e){}})()`,
          }}
        />
      </head>
      <body className="min-h-screen bg-[#09090b] text-zinc-100 antialiased selection:bg-zinc-700 selection:text-white">
        <ThemeProvider>
          <AppShell
            reviewCount={reviewCount}
            approvedCount={approvedCount}
            callerCount={callerCount}
            activeTenant={activeTenant}
            allTenants={allTenants}
            activeMarket={activeMarket}
            tenantMarkets={tenantMarkets}
            allMarkets={allMarkets}
            activeMember={activeMember}
            allMembers={allMembers}
          >
            {children}
          </AppShell>
        </ThemeProvider>
      </body>
    </html>
  );
}
