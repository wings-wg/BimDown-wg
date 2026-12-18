import type { Candidate, GraphNode } from './project.js';

const tables = new Set(['duct', 'pipe', 'cable_tray', 'conduit', 'mep_node', 'equipment', 'terminal']);
const uid = (s: unknown) => typeof s === 'string' && !!s.trim();
const classes: Record<string, Set<string>> = {
  DomainHvac: new Set(['SupplyAir', 'ExhaustAir', 'ReturnAir', 'OtherAir']),
  DomainPiping: new Set(['SupplyHydronic', 'ReturnHydronic', 'Sanitary', 'DomesticHotWater', 'DomesticColdWater',
    'FireProtectWet', 'FireProtectDry', 'FireProtectPreaction', 'FireProtectOther', 'Vent', 'OtherPipe']),
  DomainElectrical: new Set(['PowerCircuit', 'Data', 'Telephone', 'FireAlarm', 'Security', 'NurseCall', 'Controls']),
};
const count = (n: unknown) => Number.isSafeInteger(n) && Number(n) >= 0;
const key = (owner: string, port: number) => JSON.stringify([owner, port]);

export function mepTopology(next: () => string, alias: (uid: string) => string) {
  const owners = new Set<string>();
  const junctions = new Set<string>();
  const attributes: Candidate[] = [];
  const ports = new Map<string, { node: GraphNode; domain: string; peers: Set<string> }>();
  const systems = new Map<string, string | null>();
  const summary = { owners: 0, unavailable: 0, failed: 0, excluded: 0, ports: 0, systems: 0,
    open: 0, unresolved: 0, outside: 0, absentPort: 0, asymmetric: 0, pairs: 0, paths: 0, unknownDirection: 0, failedSystems: 0 };
  function observe(row: any, object: string) {
    const data = row.mep;
    if (!tables.has(row.object.table)) {
      if (data !== null) throw new Error('非机电对象携带端口');
      return;
    }
    owners.add(row.revitUniqueId);
    summary.owners++;
    if (row.object.table === 'mep_node') junctions.add(object);
    if (data?.status !== 'observed') {
      if (!['unavailable', 'extraction-failed'].includes(data?.status) || data.ports !== undefined)
        throw new Error('机电端口提取状态无效');
      if (data.status === 'unavailable') summary.unavailable++;
      else summary.failed++;
      return;
    }
    if (!Array.isArray(data.ports) || !count(data.excluded)) throw new Error('机电端口清单无效');
    summary.excluded += data.excluded;
    for (const port of data.ports) {
      const id = key(row.revitUniqueId, port?.id);
      if (!count(port?.id) || ports.has(id) || !['End', 'Curve', 'Physical'].includes(port.kind) ||
          !uid(port.domain) || ![null, 'In', 'Out', 'Bidirectional'].includes(port.direction) ||
          !(port.classification === null || uid(port.classification))) throw new Error('端口身份或分类无效');
      const node: GraphNode = { object: next(), category: '机电端口', edges: { portOwner: object } };
      function attribute(key: string, label: string, value: string) {
        attributes.push({ kind: 'text-attribute', evidence: { object: node.object, owner: 'instance', key, value },
          question: node.object + ' 的 Revit ' + label + '枚举值是什么？', answer: value });
      }
      if (port.direction !== null) attribute('Direction', '端口流向', port.direction);
      if (Object.hasOwn(classes, port.domain) && classes[port.domain].has(port.classification))
        attribute('SystemType', '端口系统分类', port.classification);
      const system = port.system;
      if (system?.status === 'observed') {
        if (!uid(system.uid) || system.uid === row.revitUniqueId || system.typeUid === system.uid ||
            !(system.typeUid === null || uid(system.typeUid)) ||
            (systems.has(system.uid) && systems.get(system.uid) !== system.typeUid))
          throw new Error('机电系统身份冲突');
        systems.set(system.uid, system.typeUid);
        node.edges.portSystem = alias(system.uid);
      } else {
        if (!['none', 'extraction-failed'].includes(system?.status) || system.uid !== undefined || system.typeUid !== undefined)
          throw new Error('机电系统状态无效');
        if (system.status === 'extraction-failed') summary.failedSystems++;
      }
      if (port.direction === null) summary.unknownDirection++;
      const peers = new Set<string>();
      const connection = port.connection;
      if (connection?.status === 'connected') {
        if (!Array.isArray(connection.peers) || !connection.peers.length) throw new Error('端口缺少对端');
        for (const peer of connection.peers) {
          if (!uid(peer?.owner) || peer.owner === row.revitUniqueId || !count(peer.port) || peers.has(key(peer.owner, peer.port)))
            throw new Error('端口对端重复或无效');
          peers.add(key(peer.owner, peer.port));
        }
      } else {
        if (!['open', 'unresolved', 'extraction-failed'].includes(connection?.status) || connection.peers !== undefined)
          throw new Error('端口连接状态无效');
        if (connection.status === 'open') summary.open++;
        else summary.unresolved++;
      }
      ports.set(id, { node, domain: port.domain, peers });
    }
  }
  function project(graph: GraphNode[], candidates: Candidate[]) {
    for (const candidate of attributes) candidates.push(candidate);
    summary.ports = ports.size;
    summary.systems = systems.size;
    const relation = (node: GraphNode, label: string, answer: string) => candidates.push({
      kind: 'relation', question: node.object + ' 的' + label + '标识是什么？', evidence: node, answer,
    });
    const occupied = new Set(graph.map(n => n.object));
    for (const [system, type] of systems) {
      if (occupied.has(alias(system))) throw new Error('机电系统与已导出对象身份冲突');
      const node: GraphNode = { object: alias(system), category: '机电系统', edges: {} };
      graph.push(node);
      if (type) relation(node, '类型', node.edges.instanceOf = alias(type));
    }
    for (const [id, { node, peers, domain }] of ports) {
      graph.push(node);
      relation(node, '所属构件', node.edges.portOwner);
      if (node.edges.portSystem) relation(node, '所属系统', node.edges.portSystem);
      for (const target of peers) {
        const other = ports.get(target);
        if (!other) {
          if (owners.has(JSON.parse(target)[0])) summary.absentPort++;
          else summary.outside++;
          continue;
        }
        if (other.domain !== domain) throw new Error('机电端口专业域冲突');
        if (!other.peers.has(id)) { summary.asymmetric++; continue; }
        if (id < target) summary.pairs++;
        const peer = other.node;
        if (peers.size > 1) node.edges['peer' + peer.object] = peer.object;
        else {
          node.edges.connectedPort = peer.object;
          relation(node, '物理对端', peer.object);
          candidates.push({ kind: 'two-hop', question: node.object + ' 的物理对端所属构件标识是什么？',
            evidence: { nodes: [{ ...node, edges: { connectedPort: peer.object } },
              { ...peer, edges: { portOwner: peer.edges.portOwner } }] }, answer: peer.edges.portOwner });
        }
      }
    }
    // One deterministic example per junction, restricted to two distinct reciprocal pairs.
    const branches = new Map<string, [GraphNode, GraphNode]>();
    const sampled = new Set<string>();
    for (const { node, peers, domain } of ports.values()) {
      const { portOwner, portSystem, connectedPort } = node.edges;
      if (!junctions.has(portOwner) || sampled.has(portOwner) || !portSystem || !connectedPort) continue;
      const remote = ports.get([...peers][0])!.node;
      if (remote.edges.connectedPort !== node.object || remote.edges.portSystem !== portSystem) continue;
      const group = JSON.stringify([portOwner, portSystem, domain]);
      const previous = branches.get(group);
      if (!previous) { branches.set(group, [remote, node]); continue; }
      const [start, entry] = previous;
      if (remote.edges.portOwner === start.edges.portOwner) continue;
      sampled.add(portOwner);
      summary.paths++;
      candidates.push({ kind: 'two-hop', evidence: { nodes: [start, entry, node, remote] },
        question: '在给出的同系统物理邻接链中，从 ' + start.edges.portOwner + ' 经 ' + portOwner + ' 到达的另一构件标识是什么？',
        answer: remote.edges.portOwner });
    }
    return summary;
  }
  return { observe, project };
}
