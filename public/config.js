// The public app. Its own server (worker-public/), never the private one. Nothing here is secret.
// code: a one-way fingerprint of the access code. The code itself is not stored anywhere.
window.BUDGET_CONFIG = {
  public: true,
  bridge: 'https://cbudget-public.automatika-0001.workers.dev',
  code: { n: 1000000, salt: '60210f7bd880bbd4dad50e6ec9a3005a', hash: '87b0fc87465c5c3bb095946b8f1ab9b4b03830c9c37d3bc237cd33cc94d051cc' }
};
