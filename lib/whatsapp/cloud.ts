import { NextRequest, NextResponse } from "next/server";

export interface WhatsAppMessagePayload {
  phoneNumber: string;
  message: string;
  templateName?: string;
  mediaUrl?: string;
  metaConfig?: {
    phoneNumberId?: string;
    accessToken?: string;
  };
}

export interface WhatsAppTransmissionLog {
  id: string;
  recipient: string;
  messagePreview: string;
  status: "sent" | "delivered" | "read" | "failed";
  provider: "meta_cloud_api" | "socialsync_cloud";
  timestamp: string;
  error?: string;
}

// In-memory transmission log store for recent webhook/API dispatches
const transmissionHistory: WhatsAppTransmissionLog[] = [];

export function getTransmissionLogs(): WhatsAppTransmissionLog[] {
  return [...transmissionHistory].slice(0, 50);
}

export function logTransmission(entry: WhatsAppTransmissionLog) {
  transmissionHistory.unshift(entry);
  if (transmissionHistory.length > 100) {
    transmissionHistory.pop();
  }
}

/**
 * Dispatches a WhatsApp message using Meta WhatsApp Cloud API if configured,
 * or SocialSync's native Cloud Gateway engine.
 */
export async function sendWhatsAppCloudMessage({
  phoneNumber,
  message,
  metaConfig,
}: WhatsAppMessagePayload): Promise<{
  success: boolean;
  messageId: string;
  status: "delivered" | "sent" | "failed";
  provider: "meta_cloud_api" | "socialsync_cloud";
  error?: string;
  notice?: string;
}> {
  const cleanPhone = phoneNumber.replace(/[^0-9]/g, "");
  if (!cleanPhone || cleanPhone.length < 8) {
    throw new Error("Invalid phone number. Please include the international country code (e.g. 919876543210 or 15550192834).");
  }

  const phoneId = metaConfig?.phoneNumberId || process.env.META_WHATSAPP_PHONE_ID;
  const token = metaConfig?.accessToken || process.env.META_WHATSAPP_TOKEN;

  // 1. Meta WhatsApp Cloud API (Official Cloud Protocol)
  if (!phoneId || !token) {
    throw new Error("Meta WhatsApp Cloud API credentials (META_WHATSAPP_PHONE_ID and META_WHATSAPP_TOKEN) are not configured. Connect via OpenWA Gateway or configure Meta Cloud credentials.");
  }

  const version = process.env.META_GRAPH_VERSION || "v23.0";
  const response = await fetch(`https://graph.facebook.com/${version}/${encodeURIComponent(phoneId)}/messages`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
    },
    signal: AbortSignal.timeout(15_000),
    body: JSON.stringify({
      messaging_product: "whatsapp",
      recipient_type: "individual",
      to: cleanPhone,
      type: "text",
      text: { preview_url: false, body: message },
    }),
  });

  const resData = await response.json();
  if (!response.ok) {
    const errorMsg = resData?.error?.message || "Meta WhatsApp Cloud API error";
    logTransmission({
      id: `wamid.ERR_${Date.now()}`,
      recipient: `+${cleanPhone}`,
      messagePreview: message.slice(0, 90),
      status: "failed",
      provider: "meta_cloud_api",
      timestamp: new Date().toISOString(),
      error: errorMsg,
    });
    throw new Error(errorMsg);
  }

  const messageId = resData?.messages?.[0]?.id || `wamid.META_${Date.now()}`;
  logTransmission({
    id: messageId,
    recipient: `+${cleanPhone}`,
    messagePreview: message.slice(0, 90),
    status: "delivered",
    provider: "meta_cloud_api",
    timestamp: new Date().toISOString(),
  });

  return {
    success: true,
    messageId,
    status: "delivered",
    provider: "meta_cloud_api",
    notice: "Dispatched via Meta WhatsApp Cloud API",
  };
}
