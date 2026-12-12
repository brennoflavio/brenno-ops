// Headlamp provides the plugin SDK and React at runtime; no bundler is needed.
const { CommonComponents, K8s, React, Utils, registerOverviewChartsProcessor } = window.pluginLib;
const { Node, Pod } = K8s.ResourceClasses;
const { parseCpu, parseRam, TO_ONE_CPU, TO_GB } = Utils.units;

function podRequest(spec, resource, parse) {
  const overhead = parse(spec.overhead?.[resource]);
  const podLevel = spec.resources?.requests?.[resource];
  if (podLevel != null) return parse(podLevel) + overhead;

  const request = container => parse(container.resources?.requests?.[resource]);
  const apps = spec.containers.reduce((sum, container) => sum + request(container), 0);

  // Restartable init containers stay running alongside later init containers and apps.
  let sidecars = 0;
  let initPeak = 0;
  for (const container of spec.initContainers ?? []) {
    const amount = request(container);
    initPeak = Math.max(initPeak, sidecars + amount);
    if (container.restartPolicy === 'Always') sidecars += amount;
  }
  return Math.max(apps + sidecars, initPeak) + overhead;
}

function requestChart(resource, title, parse, scale, unit) {
  return function RequestChart() {
    // Use the same cached queries and refresh interval as the built-in overview.
    const nodes = Node.useList({ refetchInterval: 60000 });
    const pods = Pod.useList({ refetchInterval: 60000 });
    const tile = props => React.createElement(CommonComponents.TileChart, { title, ...props });

    if (nodes.errors?.length || pods.errors?.length) return tile({ legend: 'Unavailable' });
    // Headlamp can report success before the initial lists are populated.
    if (!nodes.isSuccess || !pods.isSuccess || !nodes.items || !pods.items) {
      return tile({ data: [], total: -1, label: '…' });
    }

    const nodeNames = new Set(nodes.items.map(node => node.metadata.name));
    const total = nodes.items.reduce((sum, node) =>
      sum + parse(node.status.allocatable?.[resource] ?? node.status.capacity?.[resource]), 0
    ) / scale;
    if (!total) return tile({ legend: 'No allocatable capacity' });

    let requests = 0;
    for (const pod of pods.items) {
      if (!nodeNames.has(pod.spec.nodeName)) continue;
      if (pod.status.phase === 'Succeeded' || pod.status.phase === 'Failed') continue;
      requests += podRequest(pod.spec, resource, parse);
    }
    requests /= scale;

    return tile({
      data: [{ name: 'Requests', value: requests }],
      total,
      label: `${(100 * requests / total).toFixed(1)} %`,
      legend: `${requests.toFixed(2)} / ${Number(total.toFixed(2))} ${unit}`,
    });
  };
}

const charts = {
  cpu: requestChart('cpu', 'CPU Requests', parseCpu, TO_ONE_CPU, 'cores'),
  memory: requestChart('memory', 'Memory Requests', parseRam, TO_GB, 'GiB'),
};

registerOverviewChartsProcessor({
  id: 'resource-reservations',
  processor: existing => existing.flatMap(chart => {
    const component = charts[chart.id];
    return component ? [chart, { id: chart.id + '-requests', component }] : [chart];
  }),
});
