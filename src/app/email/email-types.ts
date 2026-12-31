export interface EmailCampaignRow {
  id: string;
  marketId: string;
  name: string;
  instantlyCampaignId: string;
  offerAngle: string | null;
  leadMagnet: string | null;
  status: string;
  dailyLimit: number;
  sentCount: number;
  openCount: number;
  replyCount: number;
  positiveReplyCount: number;
  bounceCount: number;
  lastSyncedAt: string | null;
}

export interface EnrollmentRow {
  id: string;
  companyId: string;
  campaignId: string;
  instantlyCampaignId: string;
  recipientEmail: string;
  recipientName: string | null;
  offerAngle: string | null;
  status: string;
  enrolledAt: string;
  lastEventAt: string | null;
  pausedAt: string | null;
  pauseReason: string | null;
  openCount: number;
  clickCount: number;
  replySentiment: string;
  replyPreview: string | null;
  replySubject: string | null;
  needsOwnerReply: boolean;
  humanRepliedAt: string | null;
  isHotBoosted: boolean;
  companyName: string;
  companyWebsite: string | null;
  companyPhone: string | null;
  companyCity: string | null;
  companyState: string | null;
  companyStatus: string;
}

export interface InstantlyAccountItem {
  email: string;
  status?: number | string | null;
  warmup_status?: number | string | null;
  warmup_score?: number | null;
  stat_warmup_score?: number | null;
  daily_limit?: number | null;
}

export interface RemoteCampaignItem {
  id: string;
  name: string;
  status?: number | string | null;
  daily_limit?: number | null;
}

export interface EmailWorkspaceData {
  configured: boolean;
  remoteError: string | null;
  market: { id: string; key: string; name: string } | null;
  accounts: InstantlyAccountItem[];
  remoteCampaigns: RemoteCampaignItem[];
  campaigns: EmailCampaignRow[];
  enrollments: EnrollmentRow[];
  hotReplies: EnrollmentRow[];
  enrollableCount: number;
}
