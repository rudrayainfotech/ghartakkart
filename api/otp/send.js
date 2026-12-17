const DEFAULT_AUTH_KEY = process.env.MSG91_AUTH_KEY || '584348AF6eaeRX6adcbb2fP1';
const DEFAULT_TEMPLATE_ID = process.env.MSG91_TEMPLATE_ID || '6adcb8421850695632091de3';

function setCors(res) {
  res.setHeader('Access-Control-Allow-Credentials', 'true');
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET,OPTIONS,POST');
  res.setHeader(
    'Access-Control-Allow-Headers',
    'X-CSRF-Token, X-Requested-With, Accept, Accept-Version, Content-Length, Content-MD5, Content-Type, Date, X-Api-Version'
  );
}

export default async function handler(req, res) {
  setCors(res);

  if (req.method === 'OPTIONS') {
    return res.status(200).end();
  }

  if (req.method !== 'POST') {
    return res.status(405).json({ success: false, error: 'Method not allowed' });
  }

  try {
    const { phone, templateId } = req.body || {};
    const cleanPhone = String(phone || '').replace(/\D/g, '').slice(-10);
    if (cleanPhone.length !== 10) {
      return res.status(400).json({ success: false, error: 'Valid 10-digit mobile number required' });
    }

    const effectiveTemplateId = (templateId && String(templateId).trim()) || DEFAULT_TEMPLATE_ID;
    const url = `https://control.msg91.com/api/v5/otp?template_id=${encodeURIComponent(effectiveTemplateId)}&mobile=91${cleanPhone}&otp_length=4&otp_expiry=10`;

    const apiRes = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        authkey: DEFAULT_AUTH_KEY
      },
      body: JSON.stringify({})
    });

    const data = await apiRes.json().catch(() => ({}));
    const type = String(data?.type || '').toLowerCase();
    const isSuccess = apiRes.ok && type === 'success';

    return res.status(isSuccess ? 200 : 400).json({
      success: isSuccess,
      type: data?.type || (isSuccess ? 'success' : 'error'),
      request_id: data?.request_id || '',
      message: isSuccess
        ? `OTP sent successfully to +91 ${cleanPhone}`
        : (data?.message || 'Could not send OTP right now')
    });
  } catch (err) {
    console.error('Vercel /api/otp/send error:', err);
    return res.status(500).json({
      success: false,
      error: 'Failed to reach OTP service'
    });
  }
}
