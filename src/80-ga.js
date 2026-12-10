function compareGenomes(a, b) {
    const af = Number.isFinite(a.fitness) ? a.fitness : -Infinity;
    const bf = Number.isFinite(b.fitness) ? b.fitness : -Infinity;
    if (bf !== af) return bf - af;
    const ap = finite(a.result?.progressRatio, 0);
    const bp = finite(b.result?.progressRatio, 0);
    if (bp !== ap) return bp - ap;
    const afr = finite(a.result?.frames, Infinity);
    const bfr = finite(b.result?.frames, Infinity);
    return afr - bfr;
}

class GeneticAlgorithm {
    constructor(arch, populationSize, generation = 1) {
        this.arch = normalizeArchitecture(arch);
        this.population = [];
        this.generation = generation;
        this.index = 0;
        this.lastStats = { best: -Infinity, average: -Infinity };
        this.resizePopulation(populationSize);
    }

    resizePopulation(size) {
        const target = Math.round(clamp(finite(size, DEFAULT_CONFIG.populationSize), 4, 200));
        while (this.population.length < target) this.population.push(makeGenome(this.arch));
        if (this.population.length > target) this.population.length = target;
        if (this.index >= this.population.length) this.index = Math.max(0, this.population.length - 1);
    }

    current() {
        return this.population[this.index] || null;
    }

    currentIndex() {
        return this.index;
    }

    size() {
        return this.population.length;
    }

    isComplete() {
        return this.index >= this.population.length - 1 && !!this.population[this.index]?.evaluated;
    }

    // Scores an attempt exactly once. A duplicate or stale result must never
    // overwrite a genome's fitness.
    recordResult(index, result) {
        if (!Number.isInteger(index) || index < 0 || index >= this.population.length) return false;
        if (index !== this.index) return false;
        const genome = this.population[index];
        if (!genome || genome.evaluated) return false;
        const fitness = Number.isFinite(result?.fitness) ? result.fitness : -Infinity;
        genome.fitness = fitness;
        genome.result = result ? { ...result } : null;
        genome.evaluated = true;
        return true;
    }

    // Returns true when the current generation is finished and evolved.
    advance(settings) {
        if (this.population[this.index]?.evaluated) {
            if (this.index < this.population.length - 1) {
                this.index++;
                return false;
            }
            this.evolve(settings);
            return true;
        }
        return false;
    }

    evolve(settings = {}) {
        const ranked = this.population.filter((genome) => genome.evaluated).sort(compareGenomes);
        if (ranked.length === 0) throw new Error("Cannot evolve without evaluated genomes");
        this.lastStats = {
            best: ranked[0].fitness,
            average: ranked.reduce((sum, genome) => sum + (Number.isFinite(genome.fitness) ? genome.fitness : 0), 0) / ranked.length,
        };

        const target = Math.round(clamp(finite(settings.populationSize, ranked.length), 4, 200));
        const eliteCount = Math.round(clamp(finite(settings.eliteCount, DEFAULT_CONFIG.eliteCount), 0, Math.max(0, target - 1)));
        const mutationRate = clamp(finite(settings.mutationRate, DEFAULT_CONFIG.mutationRate), 0, 1);
        const mutationStrength = clamp(finite(settings.mutationStrength, DEFAULT_CONFIG.mutationStrength), 0, 2);

        const next = [];
        for (let i = 0; i < Math.min(eliteCount, ranked.length) && next.length < target; i++) {
            // Re-evaluate elites next generation instead of reusing a score.
            const elite = cloneGenome(ranked[i]);
            elite.fitness = -Infinity;
            elite.evaluated = false;
            elite.result = null;
            next.push(elite);
        }

        while (next.length < target) {
            const parentA = this.tournament(ranked);
            const parentB = this.tournament(ranked);
            let child;
            if (Math.random() < 0.1) {
                child = cloneGenome(parentA);
            } else {
                child = crossoverGenomes(parentA, parentB);
            }
            child = mutateGenome(child, this.arch, mutationRate, mutationStrength);
            next.push(child);
        }

        this.population = next;
        this.index = 0;
        this.generation++;
        return this.lastStats;
    }

    tournament(ranked) {
        let best = null;
        const count = Math.min(3, ranked.length);
        for (let i = 0; i < count; i++) {
            const candidate = ranked[Math.floor(Math.random() * ranked.length)];
            if (!candidate) continue;
            if (!best || compareGenomes(candidate, best) < 0) best = candidate;
        }
        return best || ranked[0];
    }

    ranked() {
        return this.population.filter((genome) => genome.evaluated).sort(compareGenomes);
    }

    stats() {
        const ranked = this.ranked();
        if (ranked.length === 0) return { best: -Infinity, average: -Infinity, bestResult: null };
        return {
            best: ranked[0].fitness,
            average: ranked.reduce((sum, genome) => sum + (Number.isFinite(genome.fitness) ? genome.fitness : 0), 0) / ranked.length,
            bestResult: ranked[0].result,
        };
    }
}

function snapshotGenome(genome, arch, generation, trackKey, extra = {}) {
    return {
        schema: 2,
        observationVersion: OBSERVATION_VERSION,
        modVersion: MOD_VERSION,
        arch: { ...arch, hidden: arch.hidden.slice() },
        weights: genome.weights.slice(),
        fitness: genome.fitness,
        generation,
        trackKey,
        savedAt: new Date().toISOString(),
        result: genome.result ? { ...genome.result } : null,
        ...extra,
    };
}
