export interface NicheSmartField {
  key: string;
  label: string;
  shortLabel: string;
  options: string[];
  isCustom?: boolean;
}

export interface CustomCrmColumn {
  key: string;
  label: string;
  options: string[]; // Empty array means free-text input; non-empty means 1-click select
}

export const NICHE_SMART_FIELDS: Record<string, NicheSmartField[]> = {
  hvac: [
    {
      key: "installFocus",
      label: "Install & Replacement",
      shortLabel: "Install Focus",
      options: [
        "Full System Installs",
        "AC & Heating Replacement",
        "Service & Repair Only",
        "Commercial + Residential",
        "Verify on Call",
      ],
    },
    {
      key: "financing",
      label: "Customer Financing",
      shortLabel: "Financing",
      options: [
        "Offers Financing",
        "No Financing Listed",
        "Synchrony / GoodLeap",
        "Wells Fargo / GreenSky",
        "Ask on Call",
      ],
    },
    {
      key: "fleetSize",
      label: "Trucks / Techs",
      shortLabel: "Fleet Size",
      options: [
        "1-4 Trucks",
        "5-15 Trucks",
        "15+ Trucks",
        "Owner-Operator",
        "Ask on Call",
      ],
    },
    {
      key: "software",
      label: "Dispatch Software",
      shortLabel: "Software",
      options: [
        "ServiceTitan",
        "Housecall Pro",
        "Jobber",
        "FieldEdge",
        "Paper / None",
        "Ask on Call",
      ],
    },
  ],
  airbnb_str: [
    {
      key: "strModel",
      label: "STR / Hospitality Model",
      shortLabel: "STR Model",
      options: [
        "Full-Service STR Management",
        "Luxury Vacation Rental Portfolio",
        "Airbnb / VRBO Co-Hosting",
        "Boutique Aparthotel / Serviced Stays",
        "Corporate Housing Operator",
        "Verify on Call",
      ],
    },
    {
      key: "doorsManaged",
      label: "Listings / Properties Managed",
      shortLabel: "Listings",
      options: [
        "50+ Active Listings",
        "20-49 Active Listings",
        "10-19 Active Listings",
        "5-9 Boutique Properties",
        "Ask on Call",
      ],
    },
    {
      key: "afterHoursCoverage",
      label: "24/7 Guest & Booking Coverage",
      shortLabel: "24/7 Concierge",
      options: [
        "Needs 24/7 AI Guest Concierge",
        "Misses 2 AM Check-In / Issue Calls",
        "In-House Staff (Overwhelmed)",
        "Answering Service (Slow Triage)",
        "Ask on Call",
      ],
    },
    {
      key: "software",
      label: "PMS / Channel Manager",
      shortLabel: "STR PMS",
      options: [
        "Guesty",
        "Hostaway",
        "Hospitable",
        "OwnerRez",
        "Lodgify",
        "Streamline / Escapia",
        "Track / Cloudbeds",
        "Ask on Call",
      ],
    },
    {
      key: "directBooking",
      label: "Direct Booking & Speed-to-Lead",
      shortLabel: "Direct Booking",
      options: [
        "Direct Booking Engine Live",
        "OTA Dependent (Airbnb/VRBO)",
        "Owner Acquisition Funnel Active",
        "Ask on Call",
      ],
    },
  ],
  real_estate: [
    {
      key: "propertyFocus",
      label: "Property Focus",
      shortLabel: "Property Focus",
      options: [
        "Residential Brokerage",
        "Commercial Real Estate",
        "Luxury & Relocation",
        "Property Management",
        "Investment / Wholesale",
        "Verify on Call",
      ],
    },
    {
      key: "teamSize",
      label: "Agents / Team Size",
      shortLabel: "Team Size",
      options: [
        "Solo / Boutique (1-5)",
        "Growing Team (6-20)",
        "Large Brokerage (20+)",
        "Multi-Office Team",
        "Ask on Call",
      ],
    },
    {
      key: "listingVolume",
      label: "Active Listings",
      shortLabel: "Listings",
      options: [
        "High Volume (15+ Active)",
        "Active Seller Listings (5-15)",
        "Buyer-Focused Team",
        "New Developments",
        "Verify on Call",
      ],
    },
    {
      key: "software",
      label: "Real Estate CRM",
      shortLabel: "Current CRM",
      options: [
        "Follow Up Boss",
        "kvCORE",
        "AppFolio",
        "Buildium",
        "Sierra Interactive",
        "BoomTown",
        "Lofty / Chime",
        "GoHighLevel",
        "Ask on Call",
      ],
    },
    {
      key: "adSpend",
      label: "Paid Ads & Bleeding Spend",
      shortLabel: "Ad Spend",
      options: [
        "Google Ads Active",
        "Zillow Premier Agent",
        "Both Google + Zillow",
        "Organic / No Ads",
        "Ask on Call",
      ],
    },
    {
      key: "doorsManaged",
      label: "Doors / Units (PM)",
      shortLabel: "Doors",
      options: [
        "50+ Doors Managed",
        "100+ Doors Managed",
        "25-49 Doors",
        "Under 25 Doors",
        "Ask on Call",
      ],
    },
    {
      key: "avgPropertyPrice",
      label: "Average Listing Price",
      shortLabel: "Avg Price",
      options: [
        "$400k+ Median List Price",
        "$600k+ Luxury Focus",
        "$1M+ Ultra Luxury",
        "Under $400k",
        "Ask on Call",
      ],
    },
  ],
  roofing: [
    {
      key: "roofingFocus",
      label: "Roofing Specialty",
      shortLabel: "Specialty",
      options: [
        "Full Roof Replacement",
        "Storm & Insurance Claims",
        "Commercial Flat Roofing",
        "Metal & Tile Specialist",
        "Verify on Call",
      ],
    },
    {
      key: "financing",
      label: "Financing / Insurance",
      shortLabel: "Financing",
      options: [
        "Offers Financing",
        "Insurance Restoration Focus",
        "Cash & Retail Only",
        "Ask on Call",
      ],
    },
    {
      key: "crewSize",
      label: "Crews / Monthly Volume",
      shortLabel: "Volume",
      options: [
        "1-2 Crews (5-15 Roofs/mo)",
        "3-5 Crews (15-35 Roofs/mo)",
        "6+ Crews (35+ Roofs/mo)",
        "Ask on Call",
      ],
    },
    {
      key: "software",
      label: "Roofing CRM",
      shortLabel: "Software",
      options: [
        "AccuLynx",
        "JobNimbus",
        "Roofr",
        "ServiceTitan",
        "GoHighLevel",
        "Ask on Call",
      ],
    },
  ],
  solar: [
    {
      key: "solarFocus",
      label: "Solar Model",
      shortLabel: "Solar Model",
      options: [
        "Residential EPC / Installer",
        "Solar + Battery Storage",
        "Commercial Solar",
        "Sales Dealer",
        "Verify on Call",
      ],
    },
    {
      key: "financing",
      label: "Solar Financing",
      shortLabel: "Financing",
      options: [
        "Loan / PPA / Lease",
        "GoodLeap / Mosaic / Sunlight",
        "Cash & Loan",
        "Ask on Call",
      ],
    },
    {
      key: "installVolume",
      label: "Monthly Installs",
      shortLabel: "Volume",
      options: [
        "1-15 Installs/mo",
        "15-40 Installs/mo",
        "40+ Installs/mo",
        "Ask on Call",
      ],
    },
    {
      key: "software",
      label: "Solar Software",
      shortLabel: "Software",
      options: [
        "Aurora Solar",
        "Solo",
        "Enerflo",
        "HubSpot / Salesforce",
        "Ask on Call",
      ],
    },
  ],
  product_marketing: [
    {
      key: "targetProduct",
      label: "Target Product",
      shortLabel: "Product",
      options: [
        "FBSniper",
        "Astraventa Voice",
        "Both Products",
        "Verify Fit",
      ],
    },
    {
      key: "icpSegment",
      label: "ICP Segment",
      shortLabel: "Segment",
      options: [
        "Auto / Marketplace Resellers",
        "E-Commerce / DTC Brand",
        "Agency / B2B Services",
        "SaaS / Tech Company",
        "SMB Local Business",
        "Other Custom ICP",
      ],
    },
    {
      key: "outreachChannel",
      label: "Outreach Channel",
      shortLabel: "Channel",
      options: [
        "Cold Email Ready",
        "Email Sequence Sent",
        "Replied / Interested",
        "Demo Requested",
        "LinkedIn + Email",
      ],
    },
    {
      key: "software",
      label: "Current Stack / CRM",
      shortLabel: "Tech Stack",
      options: [
        "HubSpot",
        "GoHighLevel",
        "Salesforce",
        "Shopify / WooCommerce",
        "Custom / Unknown",
      ],
    },
  ],
  general: [
    {
      key: "serviceFocus",
      label: "Primary Service Focus",
      shortLabel: "Service Focus",
      options: [
        "High-Ticket Core Service",
        "Residential & Local Clients",
        "Commercial / B2B Accounts",
        "Recurring Retainer / Maintenance",
        "Verify on Call",
      ],
    },
    {
      key: "financing",
      label: "Payment / Financing",
      shortLabel: "Financing",
      options: [
        "Financing / Payment Plans",
        "Standard Billing",
        "Enterprise Invoicing",
        "Ask on Call",
      ],
    },
    {
      key: "teamSize",
      label: "Company Scale",
      shortLabel: "Scale",
      options: [
        "1-5 Staff",
        "6-20 Staff",
        "20+ Staff",
        "Multi-Location",
        "Ask on Call",
      ],
    },
    {
      key: "software",
      label: "Current CRM / System",
      shortLabel: "Current CRM",
      options: [
        "GoHighLevel",
        "HubSpot / Salesforce",
        "ServiceTitan / Jobber",
        "Industry Software",
        "Ask on Call",
      ],
    },
  ],
};

export function getSmartFieldsForNiche(
  nicheCategory?: string | null,
  nicheName?: string | null,
  customColumns: CustomCrmColumn[] = []
): NicheSmartField[] {
  const cat = (nicheCategory || "").toLowerCase();
  const name = (nicheName || "").toLowerCase();

  let base: NicheSmartField[];
  if (
    cat === "airbnb_str" ||
    name.includes("airbnb") ||
    name.includes("vacation rental") ||
    name.includes("short-term") ||
    name.includes("short term") ||
    name.includes("concierge") ||
    name.includes("co-host")
  ) {
    base = NICHE_SMART_FIELDS.airbnb_str!;
  } else if (cat === "hvac" || name.includes("hvac") || name.includes("air conditioning") || name.includes("heating")) {
    base = NICHE_SMART_FIELDS.hvac!;
  } else if (
    cat === "real_estate" ||
    cat === "realestate" ||
    name.includes("real estate") ||
    name.includes("realtor") ||
    name.includes("broker") ||
    name.includes("property")
  ) {
    base = NICHE_SMART_FIELDS.real_estate!;
  } else if (
    cat === "product_marketing" ||
    name.includes("product marketing") ||
    name.includes("fbsniper") ||
    name.includes("astraventa voice")
  ) {
    base = NICHE_SMART_FIELDS.product_marketing!;
  } else if (cat === "roofing" || name.includes("roof")) {
    base = NICHE_SMART_FIELDS.roofing!;
  } else if (cat === "solar" || name.includes("solar")) {
    base = NICHE_SMART_FIELDS.solar!;
  } else {
    base = NICHE_SMART_FIELDS.general!;
  }

  const customMapped: NicheSmartField[] = customColumns.map((col) => ({
    key: col.key,
    label: col.label,
    shortLabel: col.label,
    options:
      col.options && col.options.length > 0
        ? col.options
        : ["Confirmed", "Yes", "No", "In Progress", "Ask on Call"],
    isCustom: true,
  }));

  return [...base, ...customMapped];
}

export function resolveSmartFieldValue(
  lead: {
    facts?: Record<string, string>;
    financingObserved?: boolean;
    installSignalObserved?: boolean;
    onlineBookingObserved?: boolean;
    researchSummary?: string | null;
  },
  field: NicheSmartField
): string {
  const explicit = lead.facts?.[field.key];
  if (explicit && explicit.trim().length > 0) {
    return explicit.trim().replace(/\s*✓$/g, "");
  }

  const summary = (lead.researchSummary || "").toLowerCase();

  if (field.key === "financing") {
    if (lead.financingObserved || summary.includes("financing")) {
      return field.options[0] || "Offers Financing";
    }
    return "Ask on Call";
  }

  if (field.key === "installFocus" || field.key === "roofingFocus" || field.key === "solarFocus") {
    if (lead.installSignalObserved || summary.includes("install") || summary.includes("replacement")) {
      return field.options[0] || "Confirmed";
    }
    return "Verify on Call";
  }

  if (field.key === "strModel") {
    if (summary.includes("co-host")) return "Airbnb / VRBO Co-Hosting";
    if (summary.includes("serviced") || summary.includes("aparthotel") || summary.includes("boutique")) {
      return "Boutique Aparthotel / Serviced Stays";
    }
    if (summary.includes("luxury") || lead.facts?.["luxury_high_value"] === "YES") {
      return "Luxury Vacation Rental Portfolio";
    }
    if (lead.facts?.["str_vacation_rental"] === "YES" || summary.includes("vacation rental") || summary.includes("airbnb")) {
      return "Full-Service STR Management";
    }
    return "Verify on Call";
  }

  if (field.key === "afterHoursCoverage") {
    if (lead.facts?.["after_hours_24_7_need"] === "YES" || lead.facts?.["str_vacation_rental"] === "YES") {
      return "Needs 24/7 AI Guest Concierge";
    }
    return "Ask on Call";
  }

  if (field.key === "directBooking") {
    if (lead.onlineBookingObserved || summary.includes("book direct") || summary.includes("instant book")) {
      return "Direct Booking Engine Live";
    }
    return "Ask on Call";
  }

  if (field.key === "propertyFocus") {
    if (summary.includes("commercial")) return "Commercial Real Estate";
    if (summary.includes("property management")) return "Property Management";
    if (summary.includes("luxury")) return "Luxury & Relocation";
    return "Residential Brokerage";
  }

  if (field.key === "listingVolume") {
    if (summary.includes("listing") || summary.includes("seller") || lead.installSignalObserved) {
      return "Active Seller Listings (5-15)";
    }
    return "Verify on Call";
  }

  if (field.key === "serviceFocus") {
    if (lead.installSignalObserved) return "High-Ticket Core Service";
    return "Verify on Call";
  }

  if (field.key === "adSpend") {
    const hasGoogle = lead.facts?.["google_ads"] === "YES";
    const hasZillow = lead.facts?.["zillow_advertiser"] === "YES" || lead.facts?.["bleeding_ads"] === "YES";
    if (hasGoogle && hasZillow) return "Both Google + Zillow";
    if (hasGoogle) return "Google Ads Active";
    if (hasZillow) return "Zillow Premier Agent";
    if (summary.includes("google ads") || summary.includes("adwords")) return "Google Ads Active";
    if (summary.includes("zillow")) return "Zillow Premier Agent";
    return "Ask on Call";
  }

  if (field.key === "doorsManaged") {
    const doors = lead.facts?.["doors_managed"];
    if (doors) {
      const num = parseInt(doors, 10);
      if (num >= 100) return "100+ Doors Managed";
      if (num >= 50) return "50+ Doors Managed";
      if (num >= 25) return "25-49 Doors";
      return `${doors} Doors`;
    }
    if (summary.includes("100+ doors") || summary.includes("100+ units")) return "100+ Doors Managed";
    if (summary.includes("50+ doors") || summary.includes("50+ units")) return "50+ Doors Managed";
    return "Ask on Call";
  }

  if (field.key === "avgPropertyPrice") {
    const avgVal = lead.facts?.["avg_property_value"];
    if (avgVal === "$400k+" || lead.facts?.["luxury_high_value"] === "YES") {
      return "$400k+ Median List Price";
    }
    if (summary.includes("luxury") || summary.includes("million dollar")) return "$600k+ Luxury Focus";
    if (summary.includes("$400k") || summary.includes("$500k")) return "$400k+ Median List Price";
    return "Ask on Call";
  }

  return field.options[field.options.length - 1] || "Ask on Call";
}
