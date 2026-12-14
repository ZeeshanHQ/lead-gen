import React from "react";
import { notFound, redirect } from "next/navigation";
import { getDb } from "@/server/db/client";
import { getCompanyDetail } from "@/server/repo/detail";
import { getActiveTeamMember } from "@/server/repo/team";
import { canMemberAccessPath, getDefaultRouteForMember } from "@/server/domain/team";
import { requireCompanyAccess } from "@/server/auth-guards";
import { CompanyView } from "./company-view";

export const dynamic = "force-dynamic";

export default async function CompanyDetailPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  const db = await getDb();
  const { activeMember } = await getActiveTeamMember(db);
  if (!canMemberAccessPath(activeMember, `/company/${id}`)) {
    redirect(getDefaultRouteForMember(activeMember));
  }
  try {
    await requireCompanyAccess(db, id, activeMember);
  } catch {
    notFound();
  }
  const detail = await getCompanyDetail(db, id);

  if (!detail) {
    notFound();
  }

  return <CompanyView detail={detail} />;
}
