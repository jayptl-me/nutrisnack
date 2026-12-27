import React from 'react';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Sparkles, Info } from 'lucide-react';

const DashboardPage = () => {
  return (
    <div className="min-h-screen flex flex-col bg-gradient-to-b from-background to-primary/5">
      <main className="flex-1 pt-24 pb-12">
        <div className="mb-10 text-center px-4">
          <div className="inline-flex items-center justify-center p-2 bg-primary/10 backdrop-blur-sm rounded-full mb-4">
            <Sparkles className="h-5 w-5 text-primary mr-2" />
            <span className="text-sm font-medium">NutriSnack Assistant</span>
          </div>
          <h1 className="text-4xl font-bold mb-4 bg-clip-text text-transparent bg-gradient-to-r from-primary to-primary/70">
            NutriSnack Assistant
          </h1>
          <p className="text-lg text-muted-foreground max-w-2xl mx-auto">
            AI features are off for the public site.
          </p>
        </div>

        <div className="container mx-auto px-4 sm:px-6 mb-10">
          <Card className="glass-card max-w-2xl mx-auto">
            <CardHeader className="text-center">
              <div className="flex justify-center mb-2">
                <Info className="h-8 w-8 text-muted-foreground" />
              </div>
              <CardTitle>AI features are off for the public site</CardTitle>
              <CardDescription>
                Food photo analysis and the nutrition assistant are not available to public visitors.
                The owner's private API token is never sent to the browser, so these tools stay off here.
              </CardDescription>
            </CardHeader>
            <CardContent className="text-center text-sm text-muted-foreground">
              The owner can call the API directly from a server or terminal. See the README for the exact request.
            </CardContent>
          </Card>
        </div>
      </main>
    </div>
  );
}

export default DashboardPage;
