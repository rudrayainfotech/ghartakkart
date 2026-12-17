const DEFAULT_AUTH_KEY = process.env.MSG91_AUTH_KEY || '584348AF6eaeRX6adcbb2fP1';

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
    const { phone, otp } = req.body || {};
    const cleanPhone = String(phone || '').replace(/\D/g, '').slice(-10);
    const cleanOtp = String(otp || '').replace(/\D/g, '').trim();

    if (cleanPhone.length !== 10) {
      return res.status(400).json({ success: false, error: 'Valid 10-digit mobile number required' });
    }
    if (cleanOtp.length < 4) {
      return res.status(400).json({ success: false, error: 'Please enter the valid OTP' });
    }

    const url = `https://control.msg91.com/api/v5/otp/verify?otp=${encodeURIComponent(cleanOtp)}&mobile=91${cleanPhone}`;
    const apiRes = await fetch(url, {
      method: 'GET',
      headers: {
        Accept: 'application/json',
        authkey: DEFAULT_AUTH_KEY
      }
    });

    const data = await apiRes.json().catch(() => ({}));
    const type = String(data?.type || '').toLowerCase();
    const isSuccess = apiRes.ok && type === 'success';

    return res.status(isSuccess ? 200 : 400).json({
      success: isSuccess,
      type: data?.type || (isSuccess ? 'success' : 'error'),
      message: isSuccess
        ? 'OTP verified successfully'
        : (data?.message || 'Invalid OTP. Please check the code and try again.')
    });
  } catch (err) {
    console.error('Vercel /api/otp/verify error:', err);
    return res.status(500).json({
      success: false,
      error: 'Failed to verify OTP'
    });
  }
}
