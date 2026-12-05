# Control Center

Public read-only dashboard at /car-os/control/. Initial load fetches three endpoints; automatic polling rotates one endpoint every 75 seconds (each section about 225 seconds). Manual refresh fetches all. No tokens in browser. GitHub limits unauthenticated API to 60 requests/hour/IP; rate-limit responses pause polling. Lists are bounded, not repository-wide totals. Roadmap is a documented snapshot, not live issue data.
