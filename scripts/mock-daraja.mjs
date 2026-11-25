// A pretend Safaricom for offline development. Run it, then start the POS with:
//   MPESA_BASE_URL=http://localhost:4000 MPESA_CONSUMER_KEY=x MPESA_CONSUMER_SECRET=y PUBLIC_URL=http://localhost:3000 npm start
// Like the real sandbox, it calls the POS back a few seconds after each prompt.
//   MOCK_DELAY=4 (seconds)   MOCK_RESULT=success | cancel | wrongpin | silent
import http from 'node:http';
const DELAY = (parseFloat(process.env.MOCK_DELAY) || 4) * 1000, RESULT = process.env.MOCK_RESULT || 'success';
let n = 0;
http.createServer((req, res) => {
  let b = ''; req.on('data', c => b += c); req.on('end', () => {
    const send = (o, s = 200) => { res.writeHead(s, { 'content-type': 'application/json' }); res.end(JSON.stringify(o)); };
    if (req.url.startsWith('/oauth/v1/generate')) return send({ access_token: 'mock-token', expires_in: '3599' });
    const j = b ? JSON.parse(b) : {};
    if (req.url === '/mpesa/stkpush/v1/processrequest') {
      const id = 'ws_CO_MOCK_' + Date.now().toString(36) + '_' + (++n), url = j.CallBackURL;
      console.log(`[mock] prompt to ${j.PhoneNumber} for KES ${j.Amount} -> ${RESULT} in ${DELAY / 1000}s`);
      if (RESULT !== 'silent') setTimeout(() => {
        const code = { success: 0, cancel: 1032, wrongpin: 2001 }[RESULT] ?? 0;
        const body = { Body: { stkCallback: { MerchantRequestID: 'MOCK', CheckoutRequestID: id, ResultCode: code, ResultDesc: code ? 'Request failed' : 'The service request is processed successfully.',
          ...(code ? {} : { CallbackMetadata: { Item: [{ Name: 'Amount', Value: j.Amount }, { Name: 'MpesaReceiptNumber', Value: 'MOCK' + String(Date.now()).slice(-7) }, { Name: 'TransactionDate', Value: 20260101000000 }, { Name: 'PhoneNumber', Value: Number(j.PhoneNumber) }] } }) } } };
        fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }).then(r => console.log('[mock] callback ->', r.status)).catch(e => console.error('[mock] callback failed:', e.message));
      }, DELAY);
      return send({ MerchantRequestID: 'MOCK', CheckoutRequestID: id, ResponseCode: '0', ResponseDescription: 'Success. Request accepted for processing', CustomerMessage: 'Success. Request accepted for processing' });
    }
    if (req.url === '/mpesa/stkpushquery/v1/query') return send({ errorCode: '500.001.1001', errorMessage: 'The transaction is being processed' }, 500);
    send({}, 404);
  });
}).listen(parseInt(process.env.MOCK_PORT || '4000', 10), () => console.log('[mock] fake Daraja on :' + (process.env.MOCK_PORT || 4000)));
