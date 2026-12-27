// A device of the pair: it gets commands from the adapter, and asks the shared address for values itself
import fs from 'node:fs';
import http from 'node:http';

const commands = [];
const answers = [];
const objects = [];

http.createServer((req, res) => {
    let body = '';
    req.on('data', chunk => (body += chunk));
    req.on('end', () => {
        if (req.url === '/command') {
            commands.push({ time: Date.now(), ...JSON.parse(body) });
        } else if (req.url === '/object') {
            objects.push({ time: Date.now(), id: JSON.parse(body).id });
        } else if (req.url.startsWith('/report/')) {
            const since = Number(req.url.substring('/report/'.length));
            const isNew = ({ time }) => time >= since;
            const get = number => commands.filter(isNew).filter(({ instance }) => instance === number);
            const [normal, prepared, bound, ordinary] = [0, 1, 2, 3].map(get);
            const report = { commands: normal, prepared, bound, ordinary, answers: answers.filter(isNew), objects };
            res.end(JSON.stringify(report));
            return;
        } else if (/^\/packages\/[\w.-]+\.tgz$/.test(req.url)) {
            res.end(fs.readFileSync(req.url));
            return;
        } else if (req.url.startsWith('/npm/')) {
            res.statusCode = 404;
        }
        res.end();
    });
}).listen(8080, function () {
    // old commands must not be lost just because this end has closed the connection
    this.keepAliveTimeout = 120_000;
});

setInterval(() => {
    const request = http.get({ host: '172.30.0.10', port: 8123, timeout: 500, agent: false }, res => {
        let body = '';
        res.on('data', chunk => (body += chunk));
        res.on('end', () => answers.push({ time: Date.now(), ...JSON.parse(body) }));
    });
    request.on('timeout', () => request.destroy());
    request.on('error', () => {});
}, 100);
